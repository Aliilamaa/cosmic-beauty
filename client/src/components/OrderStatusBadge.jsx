import { orderStatusLabel, paymentStatusLabel } from "../utils/orderLabels.js";

export default function OrderStatusBadge({ kind = "order", value }) {
  const text =
    kind === "payment" ? paymentStatusLabel(value) : orderStatusLabel(value);
  if (!text) return null;
  const modifier = String(value).replaceAll("_", "-");
  return (
    <span
      className={`status-badge order-badge order-badge-${kind}-${modifier}`}
    >
      {text}
    </span>
  );
}
