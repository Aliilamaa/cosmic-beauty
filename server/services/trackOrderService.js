import { AppError } from "../utils/appError.js";
import {
  ORDER_PROGRESSION,
  orderStatusLabel,
  paymentMethodLabel,
  paymentStatusLabel,
} from "../utils/orderLabels.js";
import { displayOrderNumber } from "../utils/orderNumbers.js";
import { normalizeLebanonPhone } from "./storefrontCartService.js";

const TRACKING_PATTERN = /^CB-[0-9A-HJKMNP-TV-Z]{20}$/;

// One generic outcome for every failure — unknown Tracking ID, wrong phone, or
// malformed input. Callers must never be able to tell which was wrong, so this
// is constructed at a single place and returned identically in all cases.
function notFound() {
  return new AppError(
    404,
    "We couldn't find an Order matching those details.",
    "ORDER_NOT_FOUND"
  );
}

function exactKeys(input, keys) {
  return (
    Boolean(input) &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input).length === keys.length &&
    keys.every((key) => typeof input[key] === "string")
  );
}

function selections(value) {
  return Array.isArray(value)
    ? value
        .filter((entry) => entry && typeof entry === "object")
        .map(({ optionName, value: optionValue }) => ({
          optionName,
          value: optionValue,
        }))
    : [];
}

/**
 * Builds the customer timeline from authoritative status history only. No
 * timestamp is invented: steps that have not happened carry `occurredAt: null`.
 */
function buildTimeline(status, history) {
  const reachedAt = new Map();
  for (const event of history) {
    if (event.event_type !== "order_status") continue;
    if (!reachedAt.has(event.to_value))
      reachedAt.set(event.to_value, event.occurred_at);
  }
  // A step that has not been reached never carries a timestamp, even if the
  // history somehow contains a later event than the Order's current status.
  const step = (value, state) => ({
    step: value,
    label: orderStatusLabel(value),
    state,
    occurredAt: state === "upcoming" ? null : (reachedAt.get(value) ?? null),
  });

  // Terminal states that end the fulfilment story somewhere other than
  // Delivered. delivery_failed belongs here: it is not a step on the way to
  // Delivered, so showing Delivered as still upcoming would promise progress
  // that is not coming. Whether the goods were later returned to stock is
  // internal and never reaches this timeline.
  //
  // `refunded` is here for legacy Orders only. A refund no longer changes an
  // Order's status, so a delivered Order that was refunded falls through to
  // the normal progression below and still reads Delivered -- which is what
  // happened. The refund shows on paymentStatus, where it belongs.
  if (
    status === "denied" ||
    status === "cancelled" ||
    status === "refunded" ||
    status === "delivery_failed"
  ) {
    // A terminal Order must never imply further progress, so unreached steps
    // are omitted entirely rather than shown as upcoming.
    const reached = ORDER_PROGRESSION.filter((value) => reachedAt.has(value));
    return [
      ...reached.map((value) => step(value, "complete")),
      step(status, "complete"),
    ];
  }

  const currentIndex = ORDER_PROGRESSION.indexOf(status);
  return ORDER_PROGRESSION.map((value, index) =>
    step(
      value,
      index < currentIndex
        ? "complete"
        : index === currentIndex
          ? "current"
          : "upcoming"
    )
  );
}

export function createTrackOrderService({ pool, trackOrderRateLimitService }) {
  async function trackOrder(input, sourceAddress) {
    if (!exactKeys(input, ["trackingId", "phone"])) throw notFound();
    const trackingId = input.trackingId.trim().toUpperCase();
    const phone = normalizeLebanonPhone(input.phone);

    // Throttle before any lookup so a blocked caller learns nothing about
    // whether the Order exists.
    const identity = { trackingId, sourceAddress };
    await trackOrderRateLimitService.assertAllowed(identity);
    await trackOrderRateLimitService.recordAttempt(identity);

    if (!TRACKING_PATTERN.test(trackingId) || phone === null) throw notFound();

    // Both facts are required by one predicate: there is no "found the ID, now
    // check the phone" branch that could leak through timing or responses.
    const found = await pool.query(
      `SELECT id,tracking_id,order_number,status,payment_method,payment_status,placed_at,
              subtotal_cents,delivery_fee_cents,total_cents,currency
         FROM orders WHERE tracking_id=$1 AND customer_phone=$2`,
      [trackingId, phone]
    );
    if (!found.rowCount) throw notFound();
    const order = found.rows[0];

    const [items, components, history] = await Promise.all([
      pool.query(
        `SELECT id,display_order,product_name_snapshot,sellable_mode_snapshot,
                set_type_snapshot,selected_options_snapshot,unit_price_cents,
                quantity,line_total_cents
           FROM order_items WHERE order_id=$1 ORDER BY display_order`,
        [order.id]
      ),
      pool.query(
        `SELECT component.order_item_id,component.product_name_snapshot,
                component.selected_options_snapshot,component.total_quantity
           FROM order_item_components component
           JOIN order_items item ON item.id=component.order_item_id
          WHERE item.order_id=$1
          ORDER BY item.display_order,component.display_order`,
        [order.id]
      ),
      pool.query(
        `SELECT event_type,to_value,occurred_at FROM order_status_history
          WHERE order_id=$1 ORDER BY occurred_at,id`,
        [order.id]
      ),
    ]);

    // Explicit allow-list projection: internal identifiers, SKUs, inventory,
    // actors, audit data and customer PII are never copied into the response.
    return {
      order: {
        trackingId: order.tracking_id,
        displayOrderNumber: displayOrderNumber(order.order_number),
        placedAt: order.placed_at,
        status: order.status,
        statusLabel: orderStatusLabel(order.status),
        paymentMethod: order.payment_method,
        paymentMethodLabel: paymentMethodLabel(order.payment_method),
        paymentStatus: order.payment_status,
        paymentStatusLabel: paymentStatusLabel(order.payment_status),
        currency: order.currency,
        subtotalCents: order.subtotal_cents,
        deliveryFeeCents: order.delivery_fee_cents,
        totalCents: order.total_cents,
        items: items.rows.map((item) => ({
          name: item.product_name_snapshot,
          sellableMode: item.sellable_mode_snapshot,
          setType: item.set_type_snapshot,
          selections: selections(item.selected_options_snapshot),
          quantity: item.quantity,
          unitPriceCents: item.unit_price_cents,
          lineTotalCents: item.line_total_cents,
          components: components.rows
            .filter((component) => component.order_item_id === item.id)
            .map((component) => ({
              name: component.product_name_snapshot,
              selections: selections(component.selected_options_snapshot),
              quantity: component.total_quantity,
            })),
        })),
        timeline: buildTimeline(order.status, history.rows),
      },
    };
  }

  return { trackOrder };
}
