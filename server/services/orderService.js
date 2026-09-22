import { createHash, randomBytes } from "node:crypto";
import { AppError } from "../utils/appError.js";
import { createId } from "../utils/authTokens.js";
import { recordAudit } from "./auditService.js";
import {
  checkoutFields,
  parseCheckout,
  validateCartOnClient,
} from "./storefrontCartService.js";
import { validateEmail } from "../utils/validation.js";
import { priceCustomSet } from "../utils/customSetPricing.js";
import { displayOrderNumber } from "../utils/orderNumbers.js";
import { orderConfirmationSnapshot } from "../utils/orderConfirmationSnapshot.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
// Orders account in Lebanon local time, exactly as Revenue does.
const ORDER_TIME_ZONE = "Asia/Beirut";
// The single definition of "this COD Order is waiting for Admin remittance":
// the same three conditions updatePayment requires before it will create a
// payment Transaction. Stated once so the dashboard cannot drift from it.
const COD_AWAITING_PAYMENT_SQL =
  "payment_method='cash_on_delivery' AND payment_status='pending' AND status='delivered'";
// Every value here is a FULFILMENT state -- where the goods are. Refund is not
// one of them: it is a financial event, recorded on payment_status and in the
// ledger, and it leaves the fulfilment story alone. An Order that was
// delivered and later refunded was still delivered, and both the Admin list
// and Track Order keep saying so.
//
// `refunded` therefore has no entry as a TARGET anywhere below. It survives as
// a KEY only because historical rows still carry it as their order status:
// migration 014 allowed it, refundOrder used to write it, and those Orders
// must keep loading and rendering. Nothing can enter that state any more.
//
// Cancellation is available before dispatch only -- from `placed` and
// `confirmed`, where (per updatePayment's own guard) the Order is always
// unpaid, so there is never money to reverse. Once the goods are with the
// courier the answer is Delivery Failed, not Cancel: the stock is out of the
// building and cannot be credited back until someone confirms it physically
// returned. Delivered is likewise not cancellable -- that is a Refund.
//
// Deny is retired. Nothing transitions INTO `denied` any more and no code
// here knows how to; it stays a legal SOURCE state only so a historical
// denied Order can still be refunded.
//
// `delivery_failed` is terminal as a customer-facing status. The stock it
// still holds is released by confirmReturnedStock, an internal inventory
// action that leaves the status alone.
const TRANSITIONS = Object.freeze({
  placed: new Set(["confirmed", "cancelled"]),
  confirmed: new Set(["out_for_delivery", "cancelled"]),
  out_for_delivery: new Set(["delivered", "delivery_failed"]),
  delivered: new Set(),
  delivery_failed: new Set(),
  cancelled: new Set(),
  // Legacy-only source states. Both are terminal and unreachable; they are
  // listed so an Order already sitting in one is recognised rather than
  // treated as an unknown status.
  denied: new Set(),
  refunded: new Set(),
});
// Which Orders a Refund may be issued against. This is deliberately NOT read
// out of TRANSITIONS: refunding does not move an Order between fulfilment
// states, so its eligibility is its own rule. `denied` is here for the legacy
// Orders that were settled that way before Deny was retired.
const REFUNDABLE_STATUSES = new Set(["delivered", "denied"]);
// Refunding a Whish payment means asking Whish to return the money. Until that
// provider integration exists, only cash the business physically holds can be
// given back, so a Whish refund is refused rather than recorded as if it had
// happened.
const REFUNDABLE_METHODS = new Set(["cash_on_delivery"]);
function publicError(status, message, code, details) {
  const error = new AppError(status, message, code);
  if (details) error.details = details;
  return error;
}

function trackingId() {
  let value = BigInt(`0x${randomBytes(13).toString("hex")}`);
  let encoded = "";
  for (let index = 0; index < 20; index += 1) {
    encoded = CROCKFORD[Number(value & 31n)] + encoded;
    value >>= 5n;
  }
  return `CB-${encoded}`;
}

function safeMoney(value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error("Order total is unsafe");
  return number;
}

function normalizeIntent(parsed) {
  const { values, fieldErrors } = checkoutFields(
    parsed.customer,
    parsed.deliveryArea,
    parsed.paymentMethod
  );
  if (Object.keys(fieldErrors).length)
    throw publicError(
      422,
      "Correct the highlighted Checkout fields.",
      "CHECKOUT_VALIDATION_FAILED",
      { fields: fieldErrors }
    );
  return { ...parsed, customer: values };
}

function fingerprint(intent) {
  return createHash("sha256")
    .update(JSON.stringify(intent), "utf8")
    .digest("hex");
}

function selectionsSnapshot(values = []) {
  return values.map(({ optionName, value }) => ({ optionName, value }));
}

// Greeting only. Never customer data.
const INTERNAL_RECIPIENT_NAME = "Cosmic Beauty";
const INTERNAL_SUMMARY_ITEM_LIMIT = 20;
const DELIVERY_AREA_TEXT = Object.freeze({
  beirut: "Inside Beirut",
  outside_beirut: "Outside Beirut",
});

/**
 * The configured private recipient, or null when it cannot be used. Returns
 * rather than throws: a misconfigured notification address must never fail a
 * customer's checkout. Reuses the project's own email validation so the rule
 * stays in one place.
 */
function usableNotificationEmail(value) {
  try {
    return validateEmail(value, "Order notification email");
  } catch {
    return null;
  }
}

const usd = (cents) => `USD ${(Number(cents) / 100).toFixed(2)}`;

/**
 * A concise fulfillment summary for the private business notification, built
 * from the same snapshot values written to the Order. Deliberately carries no
 * database identifiers, SKUs, tokens or provider metadata; the renderer
 * escapes every line and emits the plain-text alternative.
 */
function internalOrderSummary({
  placedAt,
  customer,
  deliveryArea,
  lines,
  subtotalCents,
  deliveryFeeCents,
  totalCents,
}) {
  const rows = lines.slice(0, INTERNAL_SUMMARY_ITEM_LIMIT).map((line) => {
    const options = selectionsSnapshot(line.cart.selections)
      .map(({ optionName, value }) => `${optionName} = ${value}`)
      .join(", ");
    const components = line.components?.length
      ? ` — includes ${line.components
          .map(
            (component) =>
              `${component.product_name} ×${component.totalQuantity}`
          )
          .join(", ")}`
      : "";
    return `${line.item.quantity} × ${line.product.name}${
      options ? ` (${options})` : ""
    }${components}   ${usd(line.cart.lineTotalCents)}`;
  });
  const omitted = lines.length - rows.length;
  if (omitted > 0) rows.push(`…and ${omitted} more item(s).`);

  return [
    `Placed: ${placedAt.toISOString()}`,
    `Customer: ${customer.fullName} · ${customer.phone}`,
    `Delivery: ${DELIVERY_AREA_TEXT[deliveryArea] ?? deliveryArea} — ${customer.address}`,
    "",
    ...rows,
    "",
    `Subtotal: ${usd(subtotalCents)}`,
    `Delivery: ${usd(deliveryFeeCents)}`,
    `Total: ${usd(totalCents)}`,
    "Payment: Cash on Delivery",
  ].join("\n");
}

async function loadPublicOrder(client, id) {
  const order = await client.query("SELECT * FROM orders WHERE id=$1", [id]);
  if (!order.rowCount) return null;
  const items = await client.query(
    `SELECT display_order,product_name_snapshot,sellable_mode_snapshot,
            set_type_snapshot,selected_options_snapshot,regular_price_cents,
            sale_price_cents,unit_price_cents,quantity,line_total_cents
       FROM order_items WHERE order_id=$1 ORDER BY display_order`,
    [id]
  );
  const row = order.rows[0];
  return {
    trackingId: row.tracking_id,
    displayOrderNumber: displayOrderNumber(row.order_number),
    status: row.status,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    placedAt: row.placed_at,
    deliveryArea: row.delivery_area,
    deliveryFeeCents: row.delivery_fee_cents,
    subtotalCents: safeMoney(row.subtotal_cents),
    totalCents: safeMoney(row.total_cents),
    items: items.rows.map((item) => ({
      name: item.product_name_snapshot,
      sellableMode: item.sellable_mode_snapshot,
      setType: item.set_type_snapshot,
      selections: item.selected_options_snapshot,
      regularPriceCents: item.regular_price_cents,
      salePriceCents: item.sale_price_cents,
      unitPriceCents: item.unit_price_cents,
      quantity: item.quantity,
      lineTotalCents: safeMoney(item.line_total_cents),
    })),
  };
}

async function existingIdempotency(queryable, key, requestFingerprint) {
  const result = await queryable.query(
    "SELECT id,request_fingerprint FROM orders WHERE idempotency_key=$1",
    [key]
  );
  if (!result.rowCount) return null;
  if (result.rows[0].request_fingerprint.trim() !== requestFingerprint)
    throw publicError(
      409,
      "This placement key was already used for a different Checkout.",
      "IDEMPOTENCY_CONFLICT"
    );
  return loadPublicOrder(queryable, result.rows[0].id);
}

async function resolveProducts(client, items) {
  const products = new Map();
  for (const slug of [...new Set(items.map(({ slug }) => slug))].sort()) {
    const result = await client.query(
      `SELECT id,slug,name,sellable_mode,set_type,simple_sku,
              custom_set_pricing_mode,custom_set_discount_basis_points,custom_set_manual_price_cents
         FROM catalog_products WHERE slug=$1 AND status='active' FOR UPDATE`,
      [slug]
    );
    if (!result.rowCount)
      throw publicError(
        409,
        "An item is no longer available.",
        "ORDER_ITEM_UNAVAILABLE"
      );
    products.set(slug, result.rows[0]);
  }
  return items.map((item) => ({ item, product: products.get(item.slug) }));
}

async function resolveVariant(client, product, item) {
  const key = item.selections
    .map(({ optionValueId }) => optionValueId)
    .sort()
    .join(",");
  const result = await client.query(
    `SELECT id,sku FROM product_variants
     WHERE product_id=$1 AND is_active AND combination_key=$2 FOR UPDATE`,
    [product.id, key]
  );
  if (result.rowCount !== 1)
    throw publicError(
      409,
      "Selected product Options are no longer available.",
      "ORDER_VARIATION_UNAVAILABLE"
    );
  return result.rows[0];
}

async function resolveCustomComponents(
  client,
  product,
  selections,
  orderQuantity
) {
  async function readSelectedComponents() {
    /* Composition is already serialized by the parent catalog_products FOR UPDATE
       resolveProducts holds, which every group/choice writer takes first, so this
       reads those tables unlocked. registry stays locked: a SKU rename cascades
       into choice.component_sku without touching the parent row. */
    const result = await client.query(
      `SELECT group_row.id group_id,group_row.name group_name,group_row.display_order,
            group_row.required_quantity,choice.component_sku,
            registry.product_id,registry.variant_id,
            COALESCE(simple_product.name,variant_product.name) product_name,
            COALESCE(simple_product.id,variant_product.id) owner_product_id,
            CASE WHEN registry.product_id IS NOT NULL THEN simple_product.status='active' AND simple_product.sellable_mode='simple' AND simple_product.set_type<>'custom'
                 ELSE variant.is_active AND variant_product.status='active' AND variant_product.sellable_mode='configurable' END eligible,
            CASE WHEN registry.product_id IS NOT NULL THEN simple_product.base_price_cents ELSE variant.regular_price_cents END regular_price_cents,
            CASE WHEN registry.product_id IS NOT NULL THEN simple_product.simple_sale_price_cents ELSE variant.sale_price_cents END sale_price_cents,
            COALESCE(variant.sale_price_cents,variant.regular_price_cents,simple_product.simple_sale_price_cents,simple_product.base_price_cents) effective_price_cents,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('optionName',option_type.name,'value',option_value.value)
              ORDER BY option_type.display_order)
              FROM variant_option_values assignment
              JOIN product_option_types option_type ON option_type.id=assignment.option_type_id
              JOIN product_option_values option_value ON option_value.id=assignment.option_value_id
              WHERE assignment.variant_id=registry.variant_id),'[]'::jsonb) selections
       FROM custom_set_component_groups group_row
       JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
       JOIN catalog_skus registry ON registry.sku=choice.component_sku
       LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
       LEFT JOIN product_variants variant ON variant.id=registry.variant_id
       LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
      WHERE group_row.custom_set_product_id=$1 ORDER BY group_row.display_order,choice.display_order
      FOR SHARE OF registry`,
      [product.id]
    );
    const selected = selections.map((selection) =>
      result.rows.find(
        (row) =>
          row.group_id === selection.groupId &&
          row.component_sku === selection.sku
      )
    );
    if (selected.length < 2 || selected.some((row) => !row || !row.eligible))
      throw publicError(
        409,
        "Custom Set contents are no longer available.",
        "ORDER_SET_UNAVAILABLE"
      );
    return selected;
  }
  const selected = await readSelectedComponents();
  for (const ownerId of [
    ...new Set(selected.map((row) => row.owner_product_id)),
  ].sort())
    if (
      !(
        await client.query(
          "SELECT id FROM catalog_products WHERE id=$1 AND status='active' FOR SHARE",
          [ownerId]
        )
      ).rowCount
    )
      throw publicError(
        409,
        "A Custom Set choice is no longer eligible.",
        "ORDER_SET_UNAVAILABLE"
      );
  // Catalog writers lock these owner products before changing component prices.
  // A writer may have committed while we waited: discard the pre-lock snapshot.
  const lockedComponents = await readSelectedComponents();
  return lockedComponents.map((row) => ({
    ...row,
    totalQuantity: row.required_quantity * orderQuantity,
  }));
}

function addDemand(map, owner, quantity) {
  const kind = owner.variant_id ? "variant" : "simple";
  const id = owner.variant_id ?? owner.product_id;
  const key = `${kind}:${id}`;
  const current = map.get(key);
  if (current) current.quantity += quantity;
  else
    map.set(key, {
      key,
      kind,
      id,
      productId: owner.product_id ?? null,
      catalogProductId: owner.owner_product_id ?? owner.product_id ?? null,
      variantId: owner.variant_id ?? null,
      productName: owner.product_name,
      sku: owner.sku,
      quantity,
    });
}

async function resolveOrderLines(client, resolved, cartRows) {
  const demands = new Map();
  const lines = [];
  for (const [index, entry] of resolved.entries()) {
    const { item, product } = entry;
    const cart = cartRows[index];
    let variant = null;
    let sku = product.simple_sku;
    let components = [];
    if (product.sellable_mode === "configurable") {
      variant = await resolveVariant(client, product, item);
      sku = variant.sku;
      addDemand(
        demands,
        {
          variant_id: variant.id,
          owner_product_id: product.id,
          product_name: product.name,
          sku,
        },
        item.quantity
      );
    } else if (product.set_type === "custom") {
      components = await resolveCustomComponents(
        client,
        product,
        item.componentSelections,
        item.quantity
      );
      for (const component of components)
        addDemand(
          demands,
          {
            product_id: component.product_id,
            variant_id: component.variant_id,
            product_name: component.product_name,
            sku: component.component_sku,
          },
          component.totalQuantity
        );
      const componentTotal = components.reduce(
        (sum, component) =>
          sum + component.effective_price_cents * component.required_quantity,
        0
      );
      const authoritativePrice = priceCustomSet(componentTotal, {
        mode: product.custom_set_pricing_mode,
        discountBasisPoints: product.custom_set_discount_basis_points,
        manualPriceCents: product.custom_set_manual_price_cents,
      });
      if (
        authoritativePrice !== cart.unitPriceCents ||
        componentTotal !== cart.regularPriceCents
      )
        throw publicError(
          409,
          "A Custom Set price changed. Review the updated Cart.",
          "ORDER_CART_CHANGED"
        );
    } else {
      addDemand(
        demands,
        {
          product_id: product.id,
          product_name: product.name,
          sku,
        },
        item.quantity
      );
    }
    lines.push({ item, product, cart, variant, sku, components });
  }
  return {
    lines,
    demands: [...demands.values()].sort((a, b) => a.key.localeCompare(b.key)),
  };
}

async function lockInventory(client, demands) {
  for (const demand of demands) {
    const result = await client.query(
      demand.kind === "simple"
        ? "SELECT on_hand_quantity,reserved_quantity,available_quantity,version FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE"
        : "SELECT on_hand_quantity,reserved_quantity,available_quantity,version FROM inventory_levels WHERE variant_id=$1 FOR UPDATE",
      [demand.id]
    );
    if (!result.rowCount || result.rows[0].available_quantity < demand.quantity)
      throw publicError(
        409,
        `${demand.productName} no longer has enough availability.`,
        "ORDER_STOCK_CONFLICT"
      );
    demand.level = result.rows[0];
  }
}

async function insertOrderRow(client, values) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const publicId = trackingId();
    await client.query("SAVEPOINT order_tracking_retry");
    try {
      const result = await client.query(
        /* delivery_notes is deliberately not in this INSERT. The column stays
           for the Orders that already carry a note; a new Order simply leaves
           it NULL, which is what dropping the field from Checkout means. */
        `INSERT INTO orders
          (id,tracking_id,idempotency_key,request_fingerprint,payment_method,
           customer_name,customer_phone,customer_email,delivery_address,
           delivery_area_text,delivery_area,delivery_fee_cents,
           subtotal_cents,total_cents)
         VALUES($1,$2,$3,$4,'cash_on_delivery',$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING tracking_id,order_number,placed_at`,
        [
          values.id,
          publicId,
          values.key,
          values.fingerprint,
          values.customer.fullName,
          values.customer.phone,
          values.customer.email,
          values.customer.address,
          values.customer.area,
          values.deliveryArea,
          values.deliveryFee,
          values.subtotal,
          values.total,
        ]
      );
      await client.query("RELEASE SAVEPOINT order_tracking_retry");
      return {
        trackingId: result.rows[0].tracking_id,
        orderNumber: result.rows[0].order_number,
        placedAt: result.rows[0].placed_at,
      };
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT order_tracking_retry");
      if (
        error.code !== "23505" ||
        error.constraint !== "orders_tracking_id_key"
      )
        throw error;
    }
  }
  throw new Error("Unique Order tracking ID could not be generated");
}

async function deductInventory(client, orderId, demands) {
  const updates = [];
  for (const demand of demands) {
    const historyId = createId();
    const after = demand.level.on_hand_quantity - demand.quantity;
    await client.query(
      `INSERT INTO inventory_history
        (id,request_id,product_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
         reserved_before,reserved_change,reserved_after,available_before,available_after,
         source,reason,source_reference_type,source_reference_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,0,$8,$9,$10,'order_placement','order_placement','order',$11)`,
      [
        historyId,
        createId(),
        demand.productId,
        demand.variantId,
        demand.level.on_hand_quantity,
        -demand.quantity,
        after,
        demand.level.reserved_quantity,
        demand.level.available_quantity,
        after - demand.level.reserved_quantity,
        orderId,
      ]
    );
    const updated = await client.query(
      demand.kind === "simple"
        ? "UPDATE simple_inventory_levels SET on_hand_quantity=$2,last_history_id=$3,version=version+1,updated_at=now() WHERE product_id=$1 RETURNING version"
        : "UPDATE inventory_levels SET on_hand_quantity=$2,last_history_id=$3,version=version+1,updated_at=now() WHERE variant_id=$1 RETURNING version",
      [demand.id, after, historyId]
    );
    updates.push({
      sellableId: demand.id,
      productId: demand.catalogProductId,
      sku: demand.sku,
      version: updated.rows[0].version,
    });
    await client.query(
      `INSERT INTO order_inventory_allocations
        (id,order_id,product_id,variant_id,sellable_kind_snapshot,product_name_snapshot,
         sku_snapshot,quantity,placement_history_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        createId(),
        orderId,
        demand.productId,
        demand.variantId,
        demand.kind,
        demand.productName,
        demand.sku,
        demand.quantity,
        historyId,
      ]
    );
  }
  return updates;
}

/**
 * The one path that credits an Order's deducted stock back. Cancellation,
 * Returned Stock after a failed delivery, and Refund all reverse the same
 * allocations, so the "exactly once" rule lives here rather than being
 * restated (and eventually mis-stated) three times: an allocation already
 * marked `restocked` is skipped, which makes a second call a no-op instead
 * of a double credit. Callers supply only the inventory source name and
 * whatever precondition their own action requires.
 *
 * `requiredState` is the caller's assertion about where the stock should be
 * before it moves -- 'deducted' for Cancel and Returned Stock, which both
 * act on an Order whose goods were never consumed. Refund passes none: it
 * may reverse a consumed (delivered) Order or one already restocked through
 * the legacy deny path, and must simply not double-credit either.
 */
async function restockOrderAllocations(
  client,
  orderId,
  { source, actorUserId, requiredState = null }
) {
  const allocations = await client.query(
    `SELECT allocation.*,
            COALESCE(allocation.product_id,variant.product_id) catalog_product_id
       FROM order_inventory_allocations allocation
       LEFT JOIN product_variants variant ON variant.id=allocation.variant_id
      WHERE allocation.order_id=$1
      ORDER BY allocation.sellable_kind_snapshot,
               COALESCE(allocation.product_id,allocation.variant_id),allocation.id
      FOR UPDATE OF allocation`,
    [orderId]
  );
  if (
    requiredState &&
    allocations.rows.some((row) => row.state !== requiredState)
  )
    throw publicError(
      409,
      "Order inventory was already resolved.",
      "ORDER_INVENTORY_RESOLVED"
    );
  const updates = [];
  for (const allocation of allocations.rows) {
    if (allocation.state === "restocked") continue;
    const ownerId = allocation.product_id ?? allocation.variant_id;
    const simple = allocation.sellable_kind_snapshot === "simple";
    const level = await client.query(
      simple
        ? "SELECT on_hand_quantity,reserved_quantity,available_quantity FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE"
        : "SELECT on_hand_quantity,reserved_quantity,available_quantity FROM inventory_levels WHERE variant_id=$1 FOR UPDATE",
      [ownerId]
    );
    if (!level.rowCount) throw new Error("Order inventory owner is missing");
    const before = level.rows[0];
    const after = before.on_hand_quantity + allocation.quantity;
    const historyId = createId();
    await client.query(
      `INSERT INTO inventory_history
        (id,request_id,product_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
         reserved_before,reserved_change,reserved_after,available_before,available_after,
         source,reason,source_reference_type,source_reference_id,actor_user_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,0,$8,$9,$10,$11,$11,'order',$12,$13)`,
      [
        historyId,
        createId(),
        allocation.product_id,
        allocation.variant_id,
        before.on_hand_quantity,
        allocation.quantity,
        after,
        before.reserved_quantity,
        before.available_quantity,
        after - before.reserved_quantity,
        source,
        orderId,
        actorUserId,
      ]
    );
    const inventoryUpdate = await client.query(
      simple
        ? "UPDATE simple_inventory_levels SET on_hand_quantity=$2,last_history_id=$3,version=version+1,updated_at=now(),updated_by_user_id=$4 WHERE product_id=$1 RETURNING version"
        : "UPDATE inventory_levels SET on_hand_quantity=$2,last_history_id=$3,version=version+1,updated_at=now(),updated_by_user_id=$4 WHERE variant_id=$1 RETURNING version",
      [ownerId, after, historyId, actorUserId]
    );
    updates.push({
      sellableId: ownerId,
      productId: allocation.catalog_product_id,
      sku: allocation.sku_snapshot,
      version: inventoryUpdate.rows[0].version,
    });
    await client.query(
      "UPDATE order_inventory_allocations SET state='restocked',reversal_history_id=$2,updated_at=now() WHERE id=$1",
      [allocation.id, historyId]
    );
  }
  return updates;
}

function mapAdminOrder(row) {
  return {
    id: row.id,
    trackingId: row.tracking_id,
    displayOrderNumber: displayOrderNumber(row.order_number),
    status: row.status,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    inventoryStatus: row.inventory_status,
    customer: {
      fullName: row.customer_name,
      phone: row.customer_phone,
      email: row.customer_email,
      address: row.delivery_address,
      area: row.delivery_area_text,
      // Read-only, for the Orders that predate the field being withdrawn from
      // Checkout. Nothing writes it any more.
      notes: row.delivery_notes ?? "",
    },
    deliveryArea: row.delivery_area,
    deliveryFeeCents: row.delivery_fee_cents,
    subtotalCents: safeMoney(row.subtotal_cents),
    totalCents: safeMoney(row.total_cents),
    placedAt: row.placed_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

export function createOrderService({
  pool,
  publicApiUrl = null,
  clientUrl = null,
  emailDeliveryService,
  orderRateLimitService,
  adminNotificationService = null,
  realtimePublisher = null,
}) {
  async function affectedProductIds(queryable, inventoryUpdates) {
    const ids = new Set(inventoryUpdates.map(({ productId }) => productId));
    if (!realtimePublisher || !inventoryUpdates.length) return [...ids];
    const skus = [...new Set(inventoryUpdates.map(({ sku }) => sku))];
    const related = await queryable.query(
      `SELECT DISTINCT group_row.custom_set_product_id product_id
         FROM custom_set_group_choices choice
         JOIN custom_set_component_groups group_row ON group_row.id=choice.group_id
        WHERE choice.component_sku=ANY($1::varchar[])`,
      [skus]
    );
    for (const row of related.rows) ids.add(row.product_id);
    return [...ids];
  }

  function publishInventoryChanges(inventoryUpdates, productIds) {
    if (!realtimePublisher) return;
    for (const update of inventoryUpdates) {
      realtimePublisher.publishAdmin("inventory.updated", {
        entityId: update.sellableId,
        version: update.version,
      });
    }
    for (const productId of productIds) {
      realtimePublisher.publishAdmin("product.updated", {
        entityId: productId,
      });
      realtimePublisher.publishPublic("product.availability_changed", {
        entityId: productId,
      });
    }
  }

  function publishCommittedEvents(callback) {
    if (!realtimePublisher) return;
    try {
      callback();
    } catch (error) {
      console.error("Failed to publish committed Order event:", error.message);
    }
  }
  async function placeOrder(input, idempotencyKey, sourceAddress) {
    if (
      typeof idempotencyKey !== "string" ||
      !UUID_PATTERN.test(idempotencyKey)
    )
      throw publicError(
        400,
        "A valid Idempotency-Key is required.",
        "INVALID_IDEMPOTENCY_KEY"
      );
    const intent = normalizeIntent(parseCheckout(input));
    if (intent.paymentMethod === "whish")
      throw publicError(
        409,
        "Whish payment is not available yet.",
        "PAYMENT_METHOD_UNAVAILABLE"
      );
    const requestFingerprint = fingerprint(intent);
    const replay = await existingIdempotency(
      pool,
      idempotencyKey,
      requestFingerprint
    );
    if (replay) return { order: replay, replayed: true };
    if (!emailDeliveryService)
      throw publicError(
        503,
        "Order confirmation is temporarily unavailable.",
        "ORDER_EMAIL_UNAVAILABLE"
      );
    const rateIdentity = {
      email: intent.customer.email,
      phone: intent.customer.phone,
      sourceAddress,
    };
    await orderRateLimitService.assertAllowed(rateIdentity);
    await orderRateLimitService.recordAttempt(rateIdentity);
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const resolved = await resolveProducts(client, intent.items);
      const lockedReplay = await existingIdempotency(
        client,
        idempotencyKey,
        requestFingerprint
      );
      if (lockedReplay) {
        await client.query("COMMIT");
        return { order: lockedReplay, replayed: true };
      }
      const cart = await validateCartOnClient(client, intent.items);
      const invalid = cart.items.find(
        (row, index) =>
          row.status !== "valid" ||
          row.effectiveQuantity !== intent.items[index].quantity
      );
      if (invalid)
        throw publicError(
          409,
          invalid.message || "Cart availability changed.",
          "ORDER_CART_CHANGED",
          { line: invalid.index }
        );
      // The private new-order recipient is read here, from the same locked row
      // the delivery fee comes from, so it costs no extra query and cannot
      // change midway through placement.
      const store = await client.query(
        "SELECT beirut_delivery_fee_cents,outside_beirut_delivery_fee_cents,order_notification_email FROM store_details WHERE id=1 FOR SHARE"
      );
      if (!store.rowCount)
        throw publicError(
          409,
          "Delivery is temporarily unavailable.",
          "DELIVERY_UNAVAILABLE"
        );
      const deliveryFee =
        intent.deliveryArea === "beirut"
          ? store.rows[0].beirut_delivery_fee_cents
          : store.rows[0].outside_beirut_delivery_fee_cents;
      const total = cart.subtotalCents + deliveryFee;
      if (!Number.isSafeInteger(total))
        throw publicError(
          400,
          "Order total is too large.",
          "INVALID_ORDER_TOTAL"
        );
      const resolvedLines = await resolveOrderLines(
        client,
        resolved,
        cart.items
      );
      await lockInventory(client, resolvedLines.demands);
      const concurrentReplay = await existingIdempotency(
        client,
        idempotencyKey,
        requestFingerprint
      );
      if (concurrentReplay) {
        await client.query("COMMIT");
        return { order: concurrentReplay, replayed: true };
      }
      const orderId = createId();
      const createdOrder = await insertOrderRow(client, {
        id: orderId,
        key: idempotencyKey,
        fingerprint: requestFingerprint,
        customer: intent.customer,
        deliveryArea: intent.deliveryArea,
        deliveryFee,
        subtotal: cart.subtotalCents,
        total,
      });
      for (const [index, line] of resolvedLines.lines.entries()) {
        const itemId = createId();
        await client.query(
          `INSERT INTO order_items
            (id,order_id,display_order,product_id,variant_id,product_name_snapshot,
             sellable_mode_snapshot,set_type_snapshot,sku_snapshot,selected_options_snapshot,
             regular_price_cents,sale_price_cents,unit_price_cents,quantity,line_total_cents,
             pricing_mode_snapshot,calculated_component_total_cents,
             discount_basis_points_snapshot,manual_price_cents_snapshot)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            itemId,
            orderId,
            index,
            line.product.id,
            line.variant?.id ?? null,
            line.product.name,
            line.product.sellable_mode,
            line.product.set_type,
            line.sku,
            JSON.stringify(selectionsSnapshot(line.cart.selections)),
            line.cart.regularPriceCents,
            line.cart.salePriceCents,
            line.cart.unitPriceCents,
            line.item.quantity,
            line.cart.lineTotalCents,
            line.cart.customSetPricing?.mode ?? null,
            line.cart.customSetPricing?.componentTotalCents ?? null,
            line.cart.customSetPricing?.discountBasisPoints ?? null,
            line.cart.customSetPricing?.manualPriceCents ?? null,
          ]
        );
        for (const component of line.components)
          await client.query(
            `INSERT INTO order_item_components
              (id,order_item_id,display_order,product_id,variant_id,product_name_snapshot,
               sku_snapshot,selected_options_snapshot,required_quantity_per_set,total_quantity,
               group_id_snapshot,group_name_snapshot,regular_price_cents_snapshot,
               sale_price_cents_snapshot,effective_price_cents_snapshot)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [
              createId(),
              itemId,
              component.display_order,
              component.product_id,
              component.variant_id,
              component.product_name,
              component.component_sku,
              JSON.stringify(component.selections),
              component.required_quantity,
              component.totalQuantity,
              component.group_id,
              component.group_name,
              component.regular_price_cents,
              component.sale_price_cents,
              component.effective_price_cents,
            ]
          );
      }
      const inventoryUpdates = await deductInventory(
        client,
        orderId,
        resolvedLines.demands
      );
      const changedProductIds = await affectedProductIds(
        client,
        inventoryUpdates
      );
      await client.query(
        `INSERT INTO order_status_history(id,order_id,event_type,to_value)
         VALUES($1,$2,'order_status','placed')`,
        [createId(), orderId]
      );
      // The secure reference remains the value sent to the customer and used
      // by Track Order. The short number is display-only.
      const trackingId = createdOrder.trackingId;
      await emailDeliveryService.enqueue(client, {
        messageType: "order_confirmation",
        recipientEmail: intent.customer.email,
        templateData: orderConfirmationSnapshot({
          customer: intent.customer,
          createdOrder,
          lines: resolvedLines.lines,
          deliveryArea: intent.deliveryArea,
          subtotalCents: cart.subtotalCents,
          deliveryFeeCents: deliveryFee,
          totalCents: total,
          publicApiUrl,
          clientUrl,
        }),
        deduplicationKey: `order-confirmation/${orderId}`,
        sourceReferenceType: "order",
        sourceReferenceId: orderId,
      });
      // The private business notification. The recipient is validated first so
      // an Admin misconfiguration can never fail a customer's checkout: an
      // unusable address is skipped, never thrown. Past this guard the enqueue
      // shares the Order's transaction, so a committed Order always carries
      // both queue rows. The deduplication namespace differs from the customer
      // message, so the two can never suppress one another.
      const notificationEmail = usableNotificationEmail(
        store.rows[0].order_notification_email
      );
      if (notificationEmail)
        await emailDeliveryService.enqueue(client, {
          messageType: "internal_new_order",
          recipientEmail: notificationEmail,
          templateData: {
            recipientName: INTERNAL_RECIPIENT_NAME,
            orderReference: trackingId,
            summary: internalOrderSummary({
              placedAt: new Date(),
              customer: intent.customer,
              deliveryArea: intent.deliveryArea,
              lines: resolvedLines.lines,
              subtotalCents: cart.subtotalCents,
              deliveryFeeCents: deliveryFee,
              totalCents: total,
            }),
          },
          deduplicationKey: `internal-new-order/${orderId}`,
          sourceReferenceType: "order",
          sourceReferenceId: orderId,
        });
      // In-app bell notifications for every active account, written in the
      // same transaction so a committed Order always has them and a rolled
      // back placement leaves none. One set-based insert, not one per user.
      if (adminNotificationService)
        await adminNotificationService.notifyNewOrder(client, {
          orderId,
          trackingId,
          displayOrderNumber: displayOrderNumber(createdOrder.orderNumber),
          totalCents: total,
        });
      await client.query("COMMIT");
      publishCommittedEvents(() => {
        realtimePublisher.publishAdmin("order.created", {
          entityId: orderId,
          version: 1,
        });
        publishInventoryChanges(inventoryUpdates, changedProductIds);
        realtimePublisher.publishAdmin("notification.created", {
          entityId: orderId,
        });
      });
      return { order: await loadPublicOrder(pool, orderId), replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (
        error.code === "23505" &&
        error.constraint === "orders_idempotency_key_key"
      ) {
        const concurrent = await existingIdempotency(
          pool,
          idempotencyKey,
          requestFingerprint
        );
        if (concurrent) return { order: concurrent, replayed: true };
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function listOrders(query = {}) {
    const allowed = new Set(["status", "paymentStatus", "q", "page", "limit"]);
    if (Object.keys(query).some((key) => !allowed.has(key)))
      throw publicError(400, "Unsupported Order query.", "INVALID_ORDER_QUERY");
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw publicError(
        400,
        "Order pagination is invalid.",
        "INVALID_ORDER_QUERY"
      );
    if (query.status !== undefined && typeof query.status !== "string")
      throw publicError(400, "Order search is invalid.", "INVALID_ORDER_QUERY");
    if (
      query.paymentStatus !== undefined &&
      typeof query.paymentStatus !== "string"
    )
      throw publicError(400, "Order search is invalid.", "INVALID_ORDER_QUERY");
    const values = [];
    const where = [];
    if (query.status) {
      values.push(query.status);
      where.push(`status=$${values.length}`);
    }
    if (query.paymentStatus) {
      values.push(query.paymentStatus);
      where.push(`payment_status=$${values.length}`);
    }
    if (query.q !== undefined && typeof query.q !== "string")
      throw publicError(400, "Order search is invalid.", "INVALID_ORDER_QUERY");
    const q = query.q?.trim().slice(0, 160) ?? "";
    if (q) {
      const matches = [];
      const orderNumber = q.match(/^#?(\d+)$/)?.[1];
      if (orderNumber) {
        values.push(orderNumber.replace(/^0+(?=\d)/, ""));
        matches.push(`order_number::text=$${values.length}`);
      }
      if (!q.startsWith("#") && /^\+?[\d\s()-]+$/.test(q)) {
        const digits = q.replace(/\D/g, "");
        const national = digits.startsWith("961") ? digits.slice(3) : digits;
        const phoneCandidates = new Set(national ? [national] : []);
        if (national.length === 7) phoneCandidates.add(`0${national}`);
        if (national.length === 8 && national.startsWith("0"))
          phoneCandidates.add(national.slice(1));
        for (const phone of phoneCandidates) {
          values.push(`%${phone}%`);
          matches.push(
            `regexp_replace(customer_phone,'[^0-9]','','g') LIKE $${values.length}`
          );
        }
      }
      where.push(matches.length ? `(${matches.join(" OR ")})` : "FALSE");
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await pool.query(
      `SELECT count(*)::integer count FROM orders ${clause}`,
      values
    );
    values.push(limit, (page - 1) * limit);
    const result = await pool.query(
      `SELECT * FROM orders ${clause} ORDER BY placed_at DESC,id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values
    );
    return {
      orders: result.rows.map(mapAdminOrder),
      pagination: { page, limit, total: count.rows[0].count },
    };
  }

  async function getOrder(id) {
    if (!UUID_PATTERN.test(id))
      throw publicError(404, "Order not found", "NOT_FOUND");
    const order = await pool.query("SELECT * FROM orders WHERE id=$1", [id]);
    if (!order.rowCount) throw publicError(404, "Order not found", "NOT_FOUND");
    const [items, components, history] = await Promise.all([
      pool.query(
        "SELECT * FROM order_items WHERE order_id=$1 ORDER BY display_order",
        [id]
      ),
      pool.query(
        `SELECT component.* FROM order_item_components component JOIN order_items item ON item.id=component.order_item_id WHERE item.order_id=$1 ORDER BY item.display_order,component.display_order`,
        [id]
      ),
      pool.query(
        "SELECT * FROM order_status_history WHERE order_id=$1 ORDER BY occurred_at,id",
        [id]
      ),
    ]);
    return {
      order: mapAdminOrder(order.rows[0]),
      items: items.rows,
      components: components.rows,
      history: history.rows,
    };
  }

  async function updateStatus(id, input, actorUserId) {
    if (!UUID_PATTERN.test(id))
      throw publicError(404, "Order not found", "NOT_FOUND");
    if (
      !input ||
      Object.keys(input).some(
        (key) => !["expectedVersion", "status", "reason"].includes(key)
      ) ||
      !Number.isInteger(input.expectedVersion) ||
      typeof input.status !== "string" ||
      (input.reason !== undefined &&
        (typeof input.reason !== "string" || input.reason.trim().length > 500))
    )
      throw publicError(
        400,
        "Invalid Order status request.",
        "INVALID_ORDER_STATUS"
      );
    // A refund is a financial event, not a fulfilment status at all. It is
    // refused here with a message that says where the action actually lives,
    // rather than falling through to a generic illegal-transition error.
    if (input.status === "refunded")
      throw publicError(
        409,
        "Refund an Order through the Refund action, not a status change.",
        "REFUND_REQUIRES_REFUND_ACTION"
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM orders WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount)
        throw publicError(404, "Order not found", "NOT_FOUND");
      const order = current.rows[0];
      if (order.version !== input.expectedVersion)
        throw publicError(
          409,
          "The Order changed. Reload and try again.",
          "ORDER_CONFLICT"
        );
      if (!TRANSITIONS[order.status]?.has(input.status))
        throw publicError(
          409,
          "That Order status transition is not allowed.",
          "INVALID_ORDER_TRANSITION"
        );
      let inventoryStatus = order.inventory_status;
      let inventoryUpdates = [];
      // Cancelling is the one status change that credits stock back, and it
      // does so here because a cancelled Order's goods never left: there is
      // nothing to wait for. A failed delivery is the opposite case and is
      // handled by confirmReturnedStock, not here.
      if (input.status === "cancelled") {
        if (inventoryStatus !== "deducted")
          throw publicError(
            409,
            "Order inventory was already resolved.",
            "ORDER_INVENTORY_RESOLVED"
          );
        inventoryUpdates = await restockOrderAllocations(client, id, {
          source: "order_cancellation_return",
          actorUserId,
          requiredState: "deducted",
        });
        inventoryStatus = "restocked";
      } else if (input.status === "delivered") {
        await client.query(
          "UPDATE order_inventory_allocations SET state='consumed',updated_at=now() WHERE order_id=$1 AND state='deducted'",
          [id]
        );
        inventoryStatus = "consumed";
      }
      const updated = await client.query(
        // denied_at is deliberately absent: nothing writes it any more. The
        // column and its historical values stay untouched.
        `UPDATE orders SET status=$2::varchar,inventory_status=$3::varchar,version=version+1,updated_at=now(),
           cancelled_at=CASE WHEN $2::varchar='cancelled' THEN now() ELSE cancelled_at END,
           delivered_at=CASE WHEN $2::varchar='delivered' THEN now() ELSE delivered_at END,
           inventory_restocked_at=CASE WHEN $3::varchar='restocked' THEN now() ELSE inventory_restocked_at END
         WHERE id=$1 RETURNING *`,
        [id, input.status, inventoryStatus]
      );
      await client.query(
        `INSERT INTO order_status_history(id,order_id,event_type,from_value,to_value,reason,actor_user_id)
         VALUES($1,$2,'order_status',$3,$4,$5,$6)`,
        [
          createId(),
          id,
          order.status,
          input.status,
          input.reason?.trim() || null,
          actorUserId,
        ]
      );
      await recordAudit(client, {
        actorUserId,
        action: `order.${input.status}`,
        targetType: "order",
        targetId: id,
        metadata: { trackingId: order.tracking_id },
      });
      // Queued inside the Order's own transaction, so the customer is told an
      // Order was cancelled only if it actually was -- a rollback takes the
      // queue row with it, and the worker never sees an uncommitted message.
      // The deduplication key makes a retried cancellation reuse the existing
      // row rather than send a second notice.
      if (input.status === "cancelled")
        await emailDeliveryService.enqueue(client, {
          messageType: "customer_order_cancelled",
          recipientEmail: order.customer_email,
          templateData: {
            recipientName: order.customer_name,
            orderReference: order.tracking_id,
          },
          deduplicationKey: `order-cancelled/${id}`,
          sourceReferenceType: "order",
          sourceReferenceId: id,
        });
      const changedProductIds = await affectedProductIds(
        client,
        inventoryUpdates
      );
      await client.query("COMMIT");
      publishCommittedEvents(() => {
        realtimePublisher.publishAdmin("order.updated", {
          entityId: id,
          version: updated.rows[0].version,
        });
        publishInventoryChanges(inventoryUpdates, changedProductIds);
      });
      return { order: mapAdminOrder(updated.rows[0]) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function updatePayment(id, input, actorUserId) {
    if (!UUID_PATTERN.test(id))
      throw publicError(404, "Order not found", "NOT_FOUND");
    if (
      !input ||
      Object.keys(input).some(
        (key) =>
          !["expectedVersion", "status", "externalReference"].includes(key)
      ) ||
      !Number.isInteger(input.expectedVersion) ||
      input.status !== "paid" ||
      (input.externalReference !== undefined &&
        typeof input.externalReference !== "string")
    )
      throw publicError(
        409,
        "That payment transition is not available.",
        "INVALID_PAYMENT_TRANSITION"
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM orders WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount)
        throw publicError(404, "Order not found", "NOT_FOUND");
      const order = current.rows[0];
      if (order.version !== input.expectedVersion)
        throw publicError(
          409,
          "The Order changed. Reload and try again.",
          "ORDER_CONFLICT"
        );
      if (
        order.payment_method !== "cash_on_delivery" ||
        order.payment_status !== "pending" ||
        order.status !== "delivered"
      )
        throw publicError(
          409,
          "Cash on Delivery can be marked Paid only after delivery.",
          "INVALID_PAYMENT_TRANSITION"
        );
      const reference = input.externalReference?.trim() || null;
      if (reference && reference.length > 160)
        throw publicError(
          400,
          "Payment reference is invalid.",
          "INVALID_PAYMENT_TRANSITION"
        );
      const updated = await client.query(
        "UPDATE orders SET payment_status='paid',payment_external_reference=$2,paid_at=now(),version=version+1,updated_at=now() WHERE id=$1 RETURNING *",
        [id, reference]
      );
      // The financial event is recorded in the same transaction as the payment
      // transition, so the two can never diverge. Amounts come from the Order
      // snapshot, never from the client, and a partial unique index makes a
      // second payment for this Order impossible even under concurrency.
      const transactionId = createId();
      await client.query(
        `INSERT INTO transactions
          (id,order_id,order_tracking_id_snapshot,type,payment_method,
           amount_cents,subtotal_cents,delivery_fee_cents,currency,source,
           actor_user_id)
         VALUES($1,$2,$3,'payment',$4,$5,$6,$7,$8,'admin_cod_remittance',$9)`,
        [
          transactionId,
          id,
          order.tracking_id,
          order.payment_method,
          order.total_cents,
          order.subtotal_cents,
          order.delivery_fee_cents,
          order.currency,
          actorUserId,
        ]
      );
      await client.query(
        "INSERT INTO order_status_history(id,order_id,event_type,from_value,to_value,actor_user_id) VALUES($1,$2,'payment_status','pending','paid',$3)",
        [createId(), id, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "order.payment_paid",
        targetType: "order",
        targetId: id,
        metadata: { trackingId: order.tracking_id },
      });
      await client.query("COMMIT");
      publishCommittedEvents(() => {
        realtimePublisher.publishAdmin("order.updated", {
          entityId: id,
          version: updated.rows[0].version,
        });
        realtimePublisher.publishAdmin("transaction.created", {
          entityId: transactionId,
        });
        realtimePublisher.publishAdmin("revenue.updated", { entityId: id });
      });
      return { order: mapAdminOrder(updated.rows[0]) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  // The reversal counterpart to updatePayment, and its mirror image: it locks
  // the Order, records one immutable Transaction, and moves the Order to its
  // settled state in a single database transaction. Every amount is copied
  // from the payment being reversed -- never from the request -- so a refund
  // can only ever return exactly what was taken.
  //
  // Full refunds only in this phase. A partial unique index on the payment
  // link (migration 022) makes a second refund of the same payment impossible
  // even under concurrent requests.
  async function refundOrder(id, input, actorUserId) {
    if (!UUID_PATTERN.test(id))
      throw publicError(404, "Order not found", "NOT_FOUND");
    if (
      !input ||
      Object.keys(input).some(
        (key) => !["expectedVersion", "reason"].includes(key)
      ) ||
      !Number.isInteger(input.expectedVersion) ||
      (input.reason !== undefined &&
        (typeof input.reason !== "string" || input.reason.trim().length > 500))
    )
      throw publicError(400, "Invalid Order refund request.", "INVALID_REFUND");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM orders WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount)
        throw publicError(404, "Order not found", "NOT_FOUND");
      const order = current.rows[0];
      if (order.version !== input.expectedVersion)
        throw publicError(
          409,
          "The Order changed. Reload and try again.",
          "ORDER_CONFLICT"
        );
      if (order.payment_status !== "paid")
        throw publicError(
          409,
          "Only a paid Order can be refunded.",
          "INVALID_REFUND_TRANSITION"
        );
      if (!REFUNDABLE_METHODS.has(order.payment_method))
        throw publicError(
          409,
          "Refunding this payment method is not available yet.",
          "REFUND_PROVIDER_UNAVAILABLE"
        );
      if (!REFUNDABLE_STATUSES.has(order.status))
        throw publicError(
          409,
          "This Order can be refunded only once it is delivered or denied.",
          "INVALID_REFUND_TRANSITION"
        );
      // The payment being reversed supplies the money and the link. Reading it
      // under the Order lock also serializes concurrent refund attempts.
      const payment = await client.query(
        "SELECT * FROM transactions WHERE order_id=$1 AND type='payment'",
        [id]
      );
      if (!payment.rowCount)
        throw publicError(
          409,
          "This Order has no payment to refund.",
          "INVALID_REFUND_TRANSITION"
        );
      const original = payment.rows[0];
      const existing = await client.query(
        "SELECT 1 FROM transactions WHERE related_transaction_id=$1 AND type='refund'",
        [original.id]
      );
      if (existing.rowCount)
        throw publicError(
          409,
          "This Order was already refunded.",
          "ORDER_ALREADY_REFUNDED"
        );
      // A refunded Order's goods come back to the shelf. This runs before the
      // Order row moves so both land in the one transaction that also writes
      // the ledger: if any part fails, the rollback leaves stock, ledger and
      // Order exactly as they were. A legacy denied Order was already
      // restocked at denial time and is skipped rather than credited twice.
      const inventoryUpdates = await restockOrderAllocations(client, id, {
        source: "refund_return",
        actorUserId,
      });
      // `status` is deliberately untouched. A refunded Order keeps the
      // fulfilment state it actually reached -- a delivered Order that was
      // refunded was still delivered, and the Admin list and Track Order both
      // keep saying so. The refund lives on payment_status and in the ledger.
      const updated = await client.query(
        `UPDATE orders SET payment_status='refunded',
           inventory_status='restocked',
           inventory_restocked_at=COALESCE(inventory_restocked_at,now()),
           version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [id]
      );
      const transactionId = createId();
      await client.query(
        `INSERT INTO transactions
          (id,order_id,order_tracking_id_snapshot,type,payment_method,
           amount_cents,subtotal_cents,delivery_fee_cents,currency,source,
           related_transaction_id,actor_user_id)
         VALUES($1,$2,$3,'refund',$4,$5,$6,$7,$8,'admin_refund',$9,$10)`,
        [
          transactionId,
          id,
          order.tracking_id,
          original.payment_method,
          original.amount_cents,
          original.subtotal_cents,
          original.delivery_fee_cents,
          original.currency,
          original.id,
          actorUserId,
        ]
      );
      // One event, because one thing changed: the money came back. There is no
      // order_status row here -- writing a fulfilment transition that did not
      // happen is what put `refunded` on the Order in the first place.
      await client.query(
        `INSERT INTO order_status_history(id,order_id,event_type,from_value,to_value,reason,actor_user_id)
         VALUES($1,$2,'payment_status','paid','refunded',$3,$4)`,
        [createId(), id, input.reason?.trim() || null, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "order.refunded",
        targetType: "order",
        targetId: id,
        metadata: { trackingId: order.tracking_id },
      });
      // The amount comes from the payment row that was actually reversed, so
      // the customer is never quoted a figure the ledger does not hold. Same
      // transactional queueing as cancellation: committed with the refund or
      // not at all, and deduplicated so a retry cannot send twice.
      await emailDeliveryService.enqueue(client, {
        messageType: "customer_refund_completed",
        recipientEmail: order.customer_email,
        templateData: {
          recipientName: order.customer_name,
          orderReference: order.tracking_id,
          refundSummary: `Amount refunded: ${usd(original.amount_cents)}.`,
        },
        deduplicationKey: `refund-completed/${id}`,
        sourceReferenceType: "order",
        sourceReferenceId: id,
      });
      const changedProductIds = await affectedProductIds(
        client,
        inventoryUpdates
      );
      await client.query("COMMIT");
      publishCommittedEvents(() => {
        realtimePublisher.publishAdmin("order.updated", {
          entityId: id,
          version: updated.rows[0].version,
        });
        realtimePublisher.publishAdmin("transaction.created", {
          entityId: transactionId,
        });
        realtimePublisher.publishAdmin("revenue.updated", { entityId: id });
        publishInventoryChanges(inventoryUpdates, changedProductIds);
      });
      return { order: mapAdminOrder(updated.rows[0]) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  // The internal counterpart to Delivery Failed. A failed delivery leaves the
  // goods with the courier, not on the shelf, so the status change alone must
  // not credit stock back -- an Admin confirms here that the items physically
  // returned, and only then does the inventory move. The Order's status is
  // untouched: Returned Stock is an inventory fact, not a customer state,
  // which is why it writes an `inventory_status` history event rather than an
  // `order_status` one and never appears on the customer's tracking timeline.
  async function confirmReturnedStock(id, input, actorUserId) {
    if (!UUID_PATTERN.test(id))
      throw publicError(404, "Order not found", "NOT_FOUND");
    if (
      !input ||
      Object.keys(input).some(
        (key) => !["expectedVersion", "reason"].includes(key)
      ) ||
      !Number.isInteger(input.expectedVersion) ||
      (input.reason !== undefined &&
        (typeof input.reason !== "string" || input.reason.trim().length > 500))
    )
      throw publicError(
        400,
        "Invalid Returned Stock request.",
        "INVALID_RETURNED_STOCK"
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM orders WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount)
        throw publicError(404, "Order not found", "NOT_FOUND");
      const order = current.rows[0];
      if (order.version !== input.expectedVersion)
        throw publicError(
          409,
          "The Order changed. Reload and try again.",
          "ORDER_CONFLICT"
        );
      if (order.status !== "delivery_failed")
        throw publicError(
          409,
          "Returned Stock applies only to an Order whose delivery failed.",
          "INVALID_RETURNED_STOCK"
        );
      // The once-only guard. A second confirmation finds the Order already
      // restocked and is refused here, before any inventory row is touched.
      if (order.inventory_status !== "deducted")
        throw publicError(
          409,
          "Order inventory was already resolved.",
          "ORDER_INVENTORY_RESOLVED"
        );
      const inventoryUpdates = await restockOrderAllocations(client, id, {
        source: "failed_delivery_return",
        actorUserId,
        requiredState: "deducted",
      });
      const updated = await client.query(
        `UPDATE orders SET inventory_status='restocked',inventory_restocked_at=now(),
           version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [id]
      );
      await client.query(
        `INSERT INTO order_status_history(id,order_id,event_type,from_value,to_value,reason,actor_user_id)
         VALUES($1,$2,'inventory_status','deducted','restocked',$3,$4)`,
        [createId(), id, input.reason?.trim() || null, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "order.returned_stock",
        targetType: "order",
        targetId: id,
        metadata: { trackingId: order.tracking_id },
      });
      const changedProductIds = await affectedProductIds(
        client,
        inventoryUpdates
      );
      await client.query("COMMIT");
      publishCommittedEvents(() => {
        realtimePublisher.publishAdmin("order.updated", {
          entityId: id,
          version: updated.rows[0].version,
        });
        publishInventoryChanges(inventoryUpdates, changedProductIds);
      });
      return { order: mapAdminOrder(updated.rows[0]) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  // Operational counts for the Admin Overview. Order semantics live here, in
  // the module that owns them, rather than being restated by the dashboard:
  // the pending-COD predicate below is exactly the Mark Paid eligibility that
  // updatePayment enforces. Day and month boundaries use Asia/Beirut, matching
  // the Revenue accounting rule -- never UTC and never the Node clock.
  async function getOverviewCounts() {
    const result = await pool.query(
      `WITH bounds AS (
         SELECT date_trunc('day', now() AT TIME ZONE $1::text) AS day_start,
                date_trunc('month', now() AT TIME ZONE $1::text) AS month_start
       )
       SELECT
         count(*) FILTER (WHERE status='placed')::integer
           AS needs_confirmation,
         count(*) FILTER (WHERE status='confirmed')::integer
           AS confirmed,
         count(*) FILTER (
           WHERE status='confirmed' AND payment_status='pending'
         )::integer AS orders_in_progress,
         count(*) FILTER (WHERE status='out_for_delivery')::integer
           AS out_for_delivery,
         count(*) FILTER (
           WHERE placed_at >= (SELECT day_start FROM bounds) AT TIME ZONE $1::text
         )::integer AS placed_today,
         count(*) FILTER (
           WHERE status='delivered'
             AND placed_at >= (SELECT month_start FROM bounds) AT TIME ZONE $1::text
         )::integer AS delivered_this_month,
         count(*) FILTER (WHERE ${COD_AWAITING_PAYMENT_SQL})::integer
           AS pending_cod_count,
         COALESCE(
           SUM(total_cents) FILTER (WHERE ${COD_AWAITING_PAYMENT_SQL}), 0
         )::numeric::text AS pending_cod_amount_cents
       FROM orders`,
      [ORDER_TIME_ZONE]
    );
    const row = result.rows[0];
    return {
      orders: {
        needsConfirmation: row.needs_confirmation,
        confirmed: row.confirmed,
        ordersInProgress: row.orders_in_progress,
        outForDelivery: row.out_for_delivery,
        placedToday: row.placed_today,
        deliveredThisMonth: row.delivered_this_month,
      },
      pendingCod: {
        orderCount: row.pending_cod_count,
        // An aggregate can exceed what a single Order money column holds, so
        // it is summed as numeric and returned as an exact decimal string. It
        // never passes through safeMoney or Number.
        amountCents: row.pending_cod_amount_cents,
      },
    };
  }

  return {
    placeOrder,
    listOrders,
    getOrder,
    updateStatus,
    updatePayment,
    refundOrder,
    confirmReturnedStock,
    getOverviewCounts,
  };
}
