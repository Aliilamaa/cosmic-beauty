const ORDER_STATUS_LABELS = Object.freeze({
  placed: "Placed",
  confirmed: "Confirmed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  delivery_failed: "Delivery failed",
  denied: "Denied",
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

const INVENTORY_STATUS_LABELS = Object.freeze({
  deducted: "Stock deducted",
  consumed: "Stock finalized",
  restocked: "Stock returned",
});

const DELIVERY_AREA_LABELS = Object.freeze({
  beirut: "Inside Beirut",
  outside_beirut: "Outside Beirut",
});

function titleCase(value) {
  return String(value || "")
    .split("_")
    .filter(Boolean)
    .map((part, index) =>
      index === 0 ? part[0].toUpperCase() + part.slice(1) : part
    )
    .join(" ");
}

function label(map, value) {
  if (value === null || value === undefined || value === "") return "";
  return map[value] ?? titleCase(value);
}

export const orderStatusLabel = (value) => label(ORDER_STATUS_LABELS, value);
export const paymentStatusLabel = (value) =>
  label(PAYMENT_STATUS_LABELS, value);
export const paymentMethodLabel = (value) =>
  label(PAYMENT_METHOD_LABELS, value);
export const inventoryStatusLabel = (value) =>
  label(INVENTORY_STATUS_LABELS, value);
export const deliveryAreaLabel = (value) => label(DELIVERY_AREA_LABELS, value);

export const ORDER_STATUS_VALUES = Object.freeze(
  Object.keys(ORDER_STATUS_LABELS)
);
export const PAYMENT_STATUS_VALUES = Object.freeze(
  Object.keys(PAYMENT_STATUS_LABELS)
);
