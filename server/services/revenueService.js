import { AppError } from "../utils/appError.js";
import { displayOrderNumber } from "../utils/orderNumbers.js";

// Revenue is business analysis derived from the immutable Transactions ledger.
// It stores nothing, writes nothing, and never reads Orders or Catalog prices:
// every figure comes from money snapshotted on the financial event itself.
const REVENUE_TIME_ZONE = "Asia/Beirut";
const REVENUE_CURRENCY = "USD";
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MIN_YEAR = 2020;
const MAX_YEAR = 2100;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

// The single place a financial event becomes Revenue. Both the SQL predicate
// and the aggregation basis are generated from this map, so an event type that
// is not listed here is filtered out of every query and cannot contribute by
// accident.
//
// sign is what lets a reversal be expressed as accounting rather than as a
// second, subtractive code path: a payment adds its merchandise subtotal, a
// refund removes the subtotal it reverses. Delivery is never a basis, so the
// fee is excluded from Revenue for every method -- including Whish, where the
// customer pays it as part of one amount.
const REVENUE_RULES = Object.freeze([
  Object.freeze({
    type: "payment",
    paymentMethod: "cash_on_delivery",
    basis: "subtotal_cents",
    sign: 1,
  }),
  Object.freeze({
    type: "payment",
    paymentMethod: "whish",
    basis: "subtotal_cents",
    sign: 1,
  }),
  Object.freeze({
    type: "refund",
    paymentMethod: "cash_on_delivery",
    basis: "subtotal_cents",
    sign: -1,
  }),
  Object.freeze({
    type: "refund",
    paymentMethod: "whish",
    basis: "subtotal_cents",
    sign: -1,
  }),
]);

// A rule's basis and sign are the only rule-derived text this service puts into
// a statement. Constraining both to known values keeps that generation provably
// safe even if the rule map is edited later.
const BASIS_COLUMNS = new Set([
  "subtotal_cents",
  "amount_cents",
  "delivery_fee_cents",
]);
for (const rule of REVENUE_RULES) {
  if (!BASIS_COLUMNS.has(rule.basis))
    throw new Error(`Unsupported Revenue basis column: ${rule.basis}`);
  if (rule.sign !== 1 && rule.sign !== -1)
    throw new Error(`Unsupported Revenue sign: ${rule.sign}`);
}

function invalidQuery(message) {
  return new AppError(400, message, "INVALID_REVENUE_QUERY");
}

function scalar(value, field) {
  if (typeof value !== "string")
    throw invalidQuery(`${field} must be a single value.`);
  return value;
}

function boundedInteger(value, fallback, maximum) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value))
    throw invalidQuery("Revenue pagination is invalid.");
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum)
    throw invalidQuery("Revenue pagination is invalid.");
  return parsed;
}

function validateQuery(query) {
  const allowed = new Set(["month", "page", "limit"]);
  if (Object.keys(query).some((key) => !allowed.has(key)))
    throw invalidQuery("Unsupported Revenue query.");
  for (const [key, value] of Object.entries(query)) scalar(value, key);

  let month = null;
  if (query.month !== undefined) {
    month = query.month;
    if (!MONTH_PATTERN.test(month))
      throw invalidQuery("month must be formatted as YYYY-MM.");
    const year = Number(month.slice(0, 4));
    if (year < MIN_YEAR || year > MAX_YEAR)
      throw invalidQuery("month is outside the supported range.");
  }
  return {
    month,
    page: boundedInteger(query.page, 1, Number.MAX_SAFE_INTEGER),
    limit: boundedInteger(query.limit, DEFAULT_LIMIT, MAX_LIMIT),
  };
}

// Rule conditions and the basis CASE share parameter slots so the filter and
// the aggregation can never drift apart.
function ruleConditions(firstIndex) {
  return REVENUE_RULES.map((_, index) => ruleCondition(firstIndex, index)).join(
    " OR "
  );
}

function ruleValues() {
  return REVENUE_RULES.flatMap((rule) => [rule.type, rule.paymentMethod]);
}

// Every generated fragment addresses rules by their index in the map, so the
// filter, the signed basis, and the sign-scoped aggregates all bind the same
// parameter slots and cannot drift apart.
function ruleCondition(firstIndex, index) {
  return `(type=$${firstIndex + index * 2} AND payment_method=$${
    firstIndex + index * 2 + 1
  })`;
}

// Conditions for one direction only. Gross figures and payment counts are
// scoped to the positive rules so a reversal can never inflate what was
// received, what delivery was collected, or how many payments earned Revenue.
function signedConditions(firstIndex, sign) {
  return REVENUE_RULES.map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule.sign === sign)
    .map(({ index }) => ruleCondition(firstIndex, index))
    .join(" OR ");
}

function basisExpression(firstIndex) {
  const branches = REVENUE_RULES.map(
    (rule, index) =>
      `WHEN ${ruleCondition(firstIndex, index)} THEN ${
        rule.sign < 0 ? "-" : ""
      }${rule.basis}`
  ).join(" ");
  return `CASE ${branches} ELSE 0 END`;
}

// The refunded magnitude is reported positive: it is a display total for the
// composition breakdown, not a second Revenue calculation. revenueCents stays
// the one signed net figure.
function refundBasisExpression(firstIndex) {
  const branches = REVENUE_RULES.map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule.sign < 0)
    .map(
      ({ rule, index }) =>
        `WHEN ${ruleCondition(firstIndex, index)} THEN ${rule.basis}`
    )
    .join(" ");
  return `CASE ${branches} ELSE 0 END`;
}

function ruleFor(row) {
  return REVENUE_RULES.find(
    (rule) =>
      rule.type === row.type && rule.paymentMethod === row.payment_method
  );
}

// bigint and numeric arrive from PostgreSQL as exact decimal strings. They are
// passed through verbatim: no Number(), no parseFloat, no arithmetic. An
// aggregate over zero rows is NULL and normalizes to an exact "0".
function money(value) {
  return value === null || value === undefined ? "0" : String(value);
}

// A negative aggregate already carries its own sign from PostgreSQL. Entry
// rows do not: the stored column is always positive and the direction lives in
// the rule, so the sign is applied here rather than by arithmetic in SQL.
function signedMoney(value, sign) {
  const amount = money(value);
  return sign < 0 && amount !== "0" ? `-${amount}` : amount;
}

function emptySummary() {
  return {
    revenueCents: "0",
    amountReceivedCents: "0",
    deliveryFeeCents: "0",
    refundCents: "0",
    transactionCount: 0,
    orderCount: 0,
    currency: REVENUE_CURRENCY,
  };
}

function mapAggregate(row) {
  return {
    revenueCents: money(row.revenue_cents),
    amountReceivedCents: money(row.amount_received_cents),
    deliveryFeeCents: money(row.delivery_fee_cents),
    transactionCount: row.transaction_count,
    orderCount: row.order_count,
  };
}

export function createRevenueService({ pool }) {
  async function getMonthlyRevenue(query = {}) {
    // Fully validated before a connection is taken, so invalid input never
    // opens a snapshot or reaches the database.
    const { month, page, limit } = validateQuery(query);

    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

      // Period resolution happens inside the snapshot and on the database, in
      // the authoritative Lebanon zone. When month is omitted the current month
      // comes from now() AT TIME ZONE 'Asia/Beirut' -- never from the Node
      // process timezone, a client clock, or a hardcoded DST offset. Converting
      // a local timestamp with AT TIME ZONE applies the full IANA rule set for
      // that date, so boundaries stay correct across DST changes.
      const period = await client.query(
        `SELECT to_char(base,'YYYY-MM') AS period_month,
                base AT TIME ZONE $2::text AS starts_at,
                (base + interval '1 month') AT TIME ZONE $2::text AS ends_at
           FROM (SELECT COALESCE(($1::text || '-01')::timestamp,
                                 date_trunc('month', now() AT TIME ZONE $2::text))
                        AS base) AS resolved`,
        [month, REVENUE_TIME_ZONE]
      );
      const resolved = period.rows[0];

      // Half-open window: a payment at the first instant of the month counts,
      // one at the first instant of the next month does not.
      const filterValues = [
        resolved.starts_at,
        resolved.ends_at,
        ...ruleValues(),
      ];
      const where = `WHERE occurred_at>=$1 AND occurred_at<$2 AND (${ruleConditions(
        3
      )})`;

      // ROLLUP yields the per-method breakdown and the grand total in one pass,
      // so every total is summed by PostgreSQL over bigint rather than in JS.
      //
      // Two scopes, deliberately: revenue_cents is the signed net across every
      // qualifying event, while the gross money and the counts are restricted
      // to the positive rules. That is what keeps a refund from ever inflating
      // what was received, the delivery collected, or the number of payments
      // that earned Revenue. entry_count spans both directions because it
      // paginates the entries list, which shows reversals too.
      const positive = signedConditions(3, 1);
      const aggregate = await client.query(
        `SELECT payment_method,
                GROUPING(payment_method) is_total,
                SUM(${basisExpression(3)}) revenue_cents,
                SUM(CASE WHEN ${positive} THEN amount_cents ELSE 0 END)
                  amount_received_cents,
                SUM(CASE WHEN ${positive} THEN delivery_fee_cents ELSE 0 END)
                  delivery_fee_cents,
                SUM(${refundBasisExpression(3)}) refund_cents,
                count(*) FILTER (WHERE ${positive})::integer transaction_count,
                count(DISTINCT order_id) FILTER (WHERE ${positive})::integer
                  order_count,
                count(*)::integer entry_count
           FROM transactions ${where}
          GROUP BY ROLLUP(payment_method)
          ORDER BY is_total, payment_method`,
        filterValues
      );

      const totalRow = aggregate.rows.find((row) => row.is_total === 1);
      const summary = totalRow
        ? {
            ...mapAggregate(totalRow),
            refundCents: money(totalRow.refund_cents),
            currency: REVENUE_CURRENCY,
          }
        : emptySummary();
      // Only methods with real contributing rows appear; an absent method is
      // never fabricated as a zero line.
      const breakdown = aggregate.rows
        .filter((row) => row.is_total === 0)
        .map((row) => ({
          paymentMethod: row.payment_method,
          ...mapAggregate(row),
        }));

      const pageValues = [...filterValues, limit, (page - 1) * limit];
      const entries = await client.query(
        `SELECT entry.*,order_row.order_number
           FROM (
             SELECT id,type,order_id,order_tracking_id_snapshot,occurred_at,
                    payment_method,amount_cents,delivery_fee_cents,subtotal_cents
               FROM transactions ${where}
              ORDER BY occurred_at DESC,id DESC
              LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}
           ) entry
           JOIN orders order_row ON order_row.id=entry.order_id
          ORDER BY entry.occurred_at DESC,entry.id DESC`,
        pageValues
      );

      await client.query("COMMIT");
      return {
        period: {
          month: resolved.period_month,
          timeZone: REVENUE_TIME_ZONE,
          startsAt: resolved.starts_at,
          endsAt: resolved.ends_at,
        },
        summary,
        breakdown,
        // Deliberately narrow: no Transaction id, actor, source, external
        // reference, related transaction or audit metadata is exposed. The
        // Order relationship is carried by orderId alone, which is all the
        // existing Admin Order detail route needs.
        entries: entries.rows.map((row) => {
          const rule = ruleFor(row);
          return {
            // type is what lets a reversal be read as one: without it a refund
            // row is indistinguishable from the payment it reverses.
            type: row.type,
            orderId: row.order_id,
            trackingId: row.order_tracking_id_snapshot,
            displayOrderNumber: displayOrderNumber(row.order_number),
            occurredAt: row.occurred_at,
            paymentMethod: row.payment_method,
            amountReceivedCents: money(row.amount_cents),
            deliveryFeeCents: money(row.delivery_fee_cents),
            // A field selection driven by the rule map, never arithmetic --
            // the rule's direction supplies the sign.
            revenueCents: signedMoney(row[rule.basis], rule.sign),
          };
        }),
        // Entries list reversals as well as payments, so the page total counts
        // every qualifying event -- not transactionCount, which is payments.
        pagination: {
          page,
          limit,
          total: totalRow ? totalRow.entry_count : 0,
        },
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return { getMonthlyRevenue };
}
