/* The recording fake pool for Order placement.
 *
 * Shared because more than one suite needs a placement that runs the whole
 * real pipeline -- cart validation, pricing, inventory -- and
 * importing one test file from another would run its tests twice.
 */
export function placementPool({ failCommit = false } = {}) {
  const productId = "33333333-3333-4333-8333-333333333333";
  const relatedProductId = "44444444-4444-4444-8444-444444444444";
  const statements = [];
  let createdOrderId = null;
  let createdTrackingId = null;
  let pendingIdempotency = null;
  let committedIdempotency = null;
  let inTransaction = false;
  const orderRow = () => ({
    id: createdOrderId,
    tracking_id: createdTrackingId,
    order_number: "12",
    status: "placed",
    payment_method: "cash_on_delivery",
    payment_status: "pending",
    placed_at: new Date("2026-09-09T12:00:00.000Z"),
    delivery_area: "beirut",
    delivery_fee_cents: 500,
    subtotal_cents: 2000,
    total_cents: 2500,
  });
  const query = async (sql, values = [], connection = "pool") => {
    statements.push({ sql, values, connection });
    if (sql === "COMMIT" && failCommit) throw new Error("commit failed");
    if (sql.startsWith("BEGIN")) inTransaction = true;
    if (sql === "COMMIT" || sql === "ROLLBACK") {
      if (sql === "COMMIT" && pendingIdempotency)
        committedIdempotency = pendingIdempotency;
      pendingIdempotency = null;
      inTransaction = false;
    }
    if (
      /^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/.test(
        sql
      )
    )
      return { rows: [], rowCount: 0 };
    if (sql.includes("FROM orders WHERE idempotency_key=$1")) {
      const rows =
        committedIdempotency?.key === values[0] ? [committedIdempotency] : [];
      return { rows, rowCount: rows.length };
    }
    if (
      sql.includes("SELECT id,slug,name,sellable_mode") &&
      sql.includes("FOR UPDATE")
    )
      return {
        rows: [
          {
            id: productId,
            slug: "example",
            name: "Example Product",
            sellable_mode: "simple",
            set_type: "none",
            simple_sku: "EXAMPLE-1",
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("SELECT id,name FROM catalog_brands"))
      return { rows: [], rowCount: 0 };
    if (
      sql.includes("SELECT product.id,product.slug") &&
      sql.includes("WHERE product.slug=$1")
    )
      return {
        rows: [
          {
            id: productId,
            slug: "example",
            name: "Example Product",
            brand_id: null,
            brand_name: null,
            sellable_mode: "simple",
            set_type: "none",
            base_price_cents: 2000,
            simple_sale_price_cents: null,
            available_quantity: 5,
            primary_image_id: null,
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("FROM store_details WHERE id=1 FOR SHARE"))
      return {
        rows: [
          {
            beirut_delivery_fee_cents: 500,
            outside_beirut_delivery_fee_cents: 800,
            order_notification_email: "orders@example.test",
          },
        ],
        rowCount: 1,
      };
    if (
      sql.includes("FROM simple_inventory_levels") &&
      sql.includes("FOR UPDATE")
    )
      return {
        rows: [
          {
            on_hand_quantity: 5,
            reserved_quantity: 0,
            available_quantity: 5,
            version: 1,
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("INSERT INTO orders")) {
      createdOrderId = values[0];
      createdTrackingId = values[1];
      pendingIdempotency = {
        id: createdOrderId,
        key: values[2],
        request_fingerprint: values[3],
      };
      return {
        rows: [
          {
            tracking_id: createdTrackingId,
            order_number: "12",
            placed_at: new Date("2026-09-09T12:00:00.000Z"),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes("UPDATE simple_inventory_levels"))
      return { rows: [{ version: 2 }], rowCount: 1 };
    if (sql.includes("FROM custom_set_group_choices"))
      return {
        rows: [
          { product_id: productId },
          { product_id: relatedProductId },
          { product_id: relatedProductId },
        ],
        rowCount: 3,
      };
    if (sql === "SELECT * FROM orders WHERE id=$1")
      return { rows: [orderRow()], rowCount: 1 };
    if (sql.includes("FROM order_items WHERE order_id=$1"))
      return {
        rows: [
          {
            product_name_snapshot: "Example Product",
            sellable_mode_snapshot: "simple",
            set_type_snapshot: "none",
            selected_options_snapshot: [],
            regular_price_cents: 2000,
            sale_price_cents: null,
            unit_price_cents: 2000,
            quantity: 1,
            line_total_cents: 2000,
          },
        ],
        rowCount: 1,
      };
    return { rows: [], rowCount: 1 };
  };
  return {
    statements,
    productId,
    relatedProductId,
    get createdOrderId() {
      return createdOrderId;
    },
    query,
    async connect() {
      return {
        query: (sql, values) => query(sql, values, "transaction"),
        release() {
          if (inTransaction)
            throw new Error(
              "Order connection released before transaction ended"
            );
        },
      };
    },
  };
}
