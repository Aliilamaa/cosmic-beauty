import { orderStatusLabel, paymentMethodLabel } from "./orderLabels.js";
import { displayOrderNumber } from "./orderNumbers.js";

const selections = (values = []) =>
  values.map(({ optionName, value }) => ({ optionName, value }));

// Only public asset handles belong in image URLs; never copy storage metadata.
function thumbnailUrl(image, publicApiUrl) {
  if (!image || !publicApiUrl) return null;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      image.id
    )
  )
    return null;
  const url = new URL(
    `/api/storefront/images/${image.id}/thumbnail`,
    publicApiUrl
  );
  if (Number.isInteger(image.version) && image.version > 0)
    url.searchParams.set("v", image.version);
  return url.href;
}

export function orderConfirmationSnapshot({
  customer,
  createdOrder,
  lines,
  deliveryArea,
  subtotalCents,
  deliveryFeeCents,
  totalCents,
  publicApiUrl,
  clientUrl,
}) {
  return {
    recipientName: customer.fullName,
    orderReference: createdOrder.trackingId,
    trackingUrl: clientUrl ? new URL("/track-order", clientUrl).href : null,
    placedAt: new Date(createdOrder.placedAt).toISOString(),
    displayOrderNumber: displayOrderNumber(createdOrder.orderNumber),
    statusLabel: orderStatusLabel("placed"),
    paymentMethodLabel: paymentMethodLabel("cash_on_delivery"),
    currency: "USD",
    // Retained only for explicit legacy v2 rendering.
    summary: `Total: USD ${(totalCents / 100).toFixed(2)}. Payment: Cash on Delivery.`,
    items: lines.map((line) => ({
      name: line.product.name,
      selections: selections(line.cart.selections),
      quantity: line.item.quantity,
      unitPriceCents: line.cart.unitPriceCents,
      lineTotalCents: line.cart.lineTotalCents,
      thumbnailUrl: thumbnailUrl(line.cart.product?.primaryImage, publicApiUrl),
      components: line.components.map((component) => ({
        name: component.product_name,
        selections: selections(component.selections),
        quantityPerSet: component.required_quantity,
        quantity: component.totalQuantity,
        groupName: component.group_name ?? null,
      })),
    })),
    subtotalCents,
    deliveryFeeCents,
    totalCents,
    delivery: {
      recipientName: customer.fullName,
      address: customer.address,
      area: customer.area,
      phone: customer.phone,
      areaLabel: deliveryArea === "beirut" ? "Inside Beirut" : "Outside Beirut",
    },
  };
}
