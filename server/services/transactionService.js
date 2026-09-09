import { AppError } from "../utils/appError.js";
import { displayOrderNumber } from "../utils/orderNumbers.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TRANSACTION_TYPES = new Set(["payment", "refund"]);
const PAYMENT_METHODS = new Set(["cash_on_delivery", "whish"]);

function invalidQuery(message) {
  return new AppError(400, message, "INVALID_TRANSACTION_QUERY");
}

function scalar(value, field) {
  if (typeof value !== "string")
    throw invalidQuery(`${field} must be a single value.`);
  return value;
}

function parseDate(value, field) {
  const parsed = new Date(scalar(value, field));
  if (Number.isNaN(parsed.getTime()))
    throw invalidQuery(`${field} must be a valid date.`);
  return parsed.toISOString();
}

function positiveInteger(value, fallback) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value))
    throw invalidQuery("Transaction pagination is invalid.");
  return Number(value);
}

export function mapTransaction(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    trackingId: row.order_tracking_id_snapshot,
    displayOrderNumber: displayOrderNumber(row.order_number),
    type: row.type,
    paymentMethod: row.payment_method,
    amountCents: row.amount_cents,
    subtotalCents: row.subtotal_cents,
    deliveryFeeCents: row.delivery_fee_cents,
    currency: row.currency,
    source: row.source,
    externalReference: row.external_reference,
    relatedTransactionId: row.related_transaction_id,
    actorUserId: row.actor_user_id,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  };
}

export function createTransactionService({ pool }) {
  // Read-only by design. Transactions are written exclusively inside the
  // authoritative Order payment mutation; there is no create, update or delete
  // entry point here, and no Revenue aggregation.
  async function listTransactions(query = {}) {
    const allowed = new Set([
      "q",
      "type",
      "paymentMethod",
      "from",
      "to",
      "page",
      "limit",
    ]);
    if (Object.keys(query).some((key) => !allowed.has(key)))
      throw invalidQuery("Unsupported Transaction query.");

    for (const [key, value] of Object.entries(query)) scalar(value, key);
    const q = query.q?.trim() ?? "";
    if (q.length > 40) throw invalidQuery("Transaction search is too long.");
    const page = positiveInteger(query.page, 1);
    const limit = positiveInteger(query.limit, 25);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw invalidQuery("Transaction pagination is invalid.");
    if (query.type !== undefined && !TRANSACTION_TYPES.has(query.type))
      throw invalidQuery("Transaction type is invalid.");
    if (
      query.paymentMethod !== undefined &&
      !PAYMENT_METHODS.has(query.paymentMethod)
    )
      throw invalidQuery("Transaction payment method is invalid.");

    const from = query.from ? parseDate(query.from, "from") : null;
    const to = query.to ? parseDate(query.to, "to") : null;
    if (from && to && new Date(from).getTime() > new Date(to).getTime())
      throw invalidQuery("from must be before or equal to to.");

    const values = [];
    const where = [];
    if (query.type) {
      values.push(query.type);
      where.push(`type=$${values.length}`);
    }
    if (query.paymentMethod) {
      values.push(query.paymentMethod);
      where.push(`payment_method=$${values.length}`);
    }
    if (q) {
      values.push(`%${q}%`);
      where.push(`order_tracking_id_snapshot ILIKE $${values.length}`);
    }
    if (from) {
      values.push(from);
      where.push(`occurred_at>=$${values.length}`);
    }
    if (to) {
      values.push(to);
      where.push(`occurred_at<=$${values.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const count = await client.query(
        `SELECT count(*)::integer count FROM transactions ${clause}`,
        values
      );
      const pageValues = [...values, limit, (page - 1) * limit];
      const result = await client.query(
        `SELECT page.*,order_row.order_number
           FROM (
             SELECT * FROM transactions ${clause}
              ORDER BY occurred_at DESC,id DESC
              LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}
           ) page
           JOIN orders order_row ON order_row.id=page.order_id
          ORDER BY page.occurred_at DESC,page.id DESC`,
        pageValues
      );
      await client.query("COMMIT");
      return {
        transactions: result.rows.map(mapTransaction),
        pagination: { page, limit, total: count.rows[0].count },
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function getTransaction(id) {
    if (!UUID_PATTERN.test(id))
      throw new AppError(404, "Transaction not found", "NOT_FOUND");
    const result = await pool.query(
      `SELECT ledger.*,order_row.order_number
         FROM transactions ledger
         JOIN orders order_row ON order_row.id=ledger.order_id
        WHERE ledger.id=$1`,
      [id]
    );
    if (!result.rowCount)
      throw new AppError(404, "Transaction not found", "NOT_FOUND");
    return { transaction: mapTransaction(result.rows[0]) };
  }

  return { listTransactions, getTransaction };
}
