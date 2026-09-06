// Customer-facing wording for Order lifecycle values. Raw database labels are
// never sent to the storefront. `denied` deliberately reads as "Cancelled" for
// customers; `refunded` is reserved by the schema but Refund is not implemented.
const ORDER_STATUS_LABELS = Object.freeze({
  placed: "Placed",
  confirmed: "Confirmed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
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
