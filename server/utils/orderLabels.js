// Customer-facing wording for Order lifecycle values. Raw database labels are
// never sent to the storefront. `denied` deliberately reads as "Cancelled" for
// customers.
//
// `refunded` appears in BOTH maps below, meaning two different things. As a
// payment status it is live and current: that is where a refund is recorded.
// As an order status it is legacy only -- refunds no longer touch fulfilment,
// so nothing new can carry it, and it stays purely so historical rows render.
const ORDER_STATUS_LABELS = Object.freeze({
  placed: "Placed",
  confirmed: "Confirmed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  delivery_failed: "Delivery failed",
  denied: "Cancelled",
  cancelled: "Cancelled",
  refunded: "Refunded",
});

const PAYMENT_STATUS_LABELS = Object.freeze({
  pending: "Pending",
  paid: "Paid",
  failed: "Failed",
  refunded: "Refunded",
});

const PAYMENT_METHOD_LABELS = Object.freeze({
  cash_on_delivery: "Cash on Delivery",
  whish: "Whish Money",
});

// The forward progression a healthy Order moves through.
export const ORDER_PROGRESSION = Object.freeze([
  "placed",
  "confirmed",
  "out_for_delivery",
  "delivered",
]);

function label(map, value) {
  return map[value] ?? null;
}

export const orderStatusLabel = (value) => label(ORDER_STATUS_LABELS, value);
export const paymentStatusLabel = (value) =>
  label(PAYMENT_STATUS_LABELS, value);
export const paymentMethodLabel = (value) =>
  label(PAYMENT_METHOD_LABELS, value);
