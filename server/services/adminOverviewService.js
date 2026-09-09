import { ADMIN_ROLES } from "../utils/adminPermissions.js";

// How many rows each list section shows. Bounded by construction: the endpoint
// takes no parameters, so a caller can never widen them.
const RECENT_ORDER_LIMIT = 10;
const LOW_STOCK_LIMIT = 8;

// Only the fields the dashboard needs. Deliberately narrower than the Orders
// page projection: phone, email, delivery address and notes are dropped.
function overviewOrder(order) {
  return {
    id: order.id,
    trackingId: order.trackingId,
    displayOrderNumber: order.displayOrderNumber,
    customerName: order.customer?.fullName ?? "",
    placedAt: order.placedAt,
    totalCents: order.totalCents,
    status: order.status,
    paymentStatus: order.paymentStatus,
  };
}

function overviewStockItem(item) {
  return {
    sellableId: item.sellableId,
    productId: item.productId,
    productName: item.productName,
    sku: item.sku,
    primaryImage: item.primaryImage,
    availableQuantity: item.availableQuantity,
    threshold: item.effectiveLowStockThreshold,
  };
}

/**
 * Composition only. Every figure here comes from the service that owns the
 * rule: Revenue from revenueService, stock states from inventoryService, Order
 * semantics from orderService. This module defines no business rule of its own.
 */
export function createAdminOverviewService({
  revenueService,
  orderService,
  inventoryService,
}) {
  async function getOverview(role) {
    const isAdmin = role === ADMIN_ROLES.ADMIN;

    // Independent sources run concurrently. allSettled so one failing data
    // source degrades its own widget instead of destroying the dashboard --
    // authentication and authorization have already run and are not affected.
    const sources = [
      ["revenue", isAdmin ? () => revenueService.getMonthlyRevenue({}) : null],
      ["orders", () => orderService.getOverviewCounts()],
      [
        "recentOrders",
        () => orderService.listOrders({ limit: String(RECENT_ORDER_LIMIT) }),
      ],
      [
        "lowStock",
        () =>
          inventoryService.listInventory({
            stockState: "low_stock",
            pageSize: LOW_STOCK_LIMIT,
          }),
      ],
      [
        "outOfStock",
        () =>
          inventoryService.listInventory({
            stockState: "sold_out",
            pageSize: 1,
          }),
      ],
    ].filter(([, load]) => load);

    const settled = await Promise.allSettled(sources.map(([, load]) => load()));
    const results = new Map(
      sources.map(([key], index) => [key, settled[index]])
    );
    const unavailable = [];
    const valueOf = (key) => {
      const outcome = results.get(key);
      if (outcome?.status === "fulfilled") return outcome.value;
      // The key is reported, never the underlying error text.
      if (outcome) unavailable.push(key);
      return null;
    };

    const revenue = valueOf("revenue");
    const counts = valueOf("orders");
    const recent = valueOf("recentOrders");
    const lowStock = valueOf("lowStock");
    const outOfStock = valueOf("outOfStock");

    const overview = {
      role,
      generatedAt: new Date().toISOString(),
      orders: counts?.orders ?? null,
      recentOrders: recent ? recent.orders.map(overviewOrder) : null,
      inventory:
        lowStock || outOfStock
          ? {
              lowStockCount: lowStock?.pagination.total ?? null,
              outOfStockCount: outOfStock?.pagination.total ?? null,
              lowStock: lowStock
                ? lowStock.inventory.map(overviewStockItem)
                : [],
            }
          : null,
      capabilities: {
        orders: true,
        inventory: true,
        products: true,
        revenue: isAdmin,
        users: isAdmin,
      },
      unavailable,
    };

    if (counts)
      overview.pendingCod = {
        orderCount: counts.pendingCod.orderCount,
        // The monetary aggregate is a financial figure of the same class as
        // Revenue, so it is omitted from the wire contract for Staff rather
        // than sent and hidden.
        ...(isAdmin ? { amountCents: counts.pendingCod.amountCents } : {}),
      };
    else overview.pendingCod = null;

    // Revenue is Admin-only: for Staff the key never exists at all.
    if (isAdmin)
      overview.revenue = revenue
        ? {
            month: revenue.period.month,
            timeZone: revenue.period.timeZone,
            revenueCents: revenue.summary.revenueCents,
            currency: revenue.summary.currency,
          }
        : null;

    return overview;
  }

  return { getOverview };
}
