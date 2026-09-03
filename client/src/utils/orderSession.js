const PLACEMENT_KEY = "cosmicBeauty.orderPlacement.v1";
const CONFIRMATION_KEY = "cosmicBeauty.orderConfirmation.v1";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TRACKING_PATTERN = /^CB-[0-9A-HJKMNP-TV-Z]{20}$/;

function canonicalIntent(intent) {
  return {
    items: intent.items.map((item) => ({
      slug: item.slug,
      quantity: item.quantity,
      selections: [...(item.selections ?? [])]
        .map(({ optionTypeId, optionValueId }) => ({
          optionTypeId: optionTypeId.toLowerCase(),
          optionValueId: optionValueId.toLowerCase(),
        }))
        .sort((left, right) =>
          left.optionTypeId.localeCompare(right.optionTypeId)
        ),
      // A Custom Set is only defined by the components chosen for it. Dropping
      // them here left the placement describing a Set with no choices, which
      // the server can only refuse -- and made the idempotency digest blind to
      // a change of component. Canonicalised exactly as the server does, so
      // the same basket always digests to the same key.
      ...((item.componentSelections ?? []).length
        ? {
            componentSelections: [...item.componentSelections]
              .map(({ groupId, sku }) => ({
                groupId: groupId.toLowerCase(),
                sku: sku.trim().toUpperCase(),
              }))
              .sort((left, right) => left.groupId.localeCompare(right.groupId)),
          }
        : {}),
    })),
    customer: {
      fullName: intent.customer.fullName,
      phone: intent.customer.phone,
      email: intent.customer.email,
      address: intent.customer.address,
      area: intent.customer.area,
      notes: intent.customer.notes,
    },
    deliveryArea: intent.deliveryArea,
    paymentMethod: intent.paymentMethod,
  };
}

async function digest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function read(key) {
  try {
    return JSON.parse(sessionStorage.getItem(key) || "null");
  } catch {
    sessionStorage.removeItem(key);
    return null;
  }
}

export async function resolvePlacement(intent) {
  const normalizedIntent = canonicalIntent(intent);
  const intentDigest = await digest(normalizedIntent);
  const retained = read(PLACEMENT_KEY);
  if (
    retained?.intentDigest === intentDigest &&
    UUID_PATTERN.test(retained.idempotencyKey)
  )
    return { intent: normalizedIntent, ...retained };
  const placement = { intentDigest, idempotencyKey: crypto.randomUUID() };
  sessionStorage.setItem(PLACEMENT_KEY, JSON.stringify(placement));
  return { intent: normalizedIntent, ...placement };
}

export function clearPlacement() {
  sessionStorage.removeItem(PLACEMENT_KEY);
}

function validMoney(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function saveConfirmation(order) {
  if (
    !order ||
    !TRACKING_PATTERN.test(order.trackingId) ||
    !Array.isArray(order.items) ||
    !validMoney(order.subtotalCents) ||
    !validMoney(order.deliveryFeeCents) ||
    !validMoney(order.totalCents)
  )
    throw new TypeError("Order confirmation is invalid");
  const confirmation = {
    trackingId: order.trackingId,
    status: order.status,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    placedAt: order.placedAt,
    deliveryArea: order.deliveryArea,
    deliveryFeeCents: order.deliveryFeeCents,
    subtotalCents: order.subtotalCents,
    totalCents: order.totalCents,
    items: order.items.map((item) => ({
      name: item.name,
      selections: Array.isArray(item.selections) ? item.selections : [],
      regularPriceCents: item.regularPriceCents,
      salePriceCents: item.salePriceCents,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      lineTotalCents: item.lineTotalCents,
    })),
  };
  sessionStorage.setItem(CONFIRMATION_KEY, JSON.stringify(confirmation));
  return confirmation;
}

export function loadConfirmation() {
  const confirmation = read(CONFIRMATION_KEY);
  if (
    !confirmation ||
    !TRACKING_PATTERN.test(confirmation.trackingId) ||
    !Array.isArray(confirmation.items) ||
    !validMoney(confirmation.subtotalCents) ||
    !validMoney(confirmation.deliveryFeeCents) ||
    !validMoney(confirmation.totalCents)
  ) {
    sessionStorage.removeItem(CONFIRMATION_KEY);
    return null;
  }
  return confirmation;
}

export const orderSessionKeys = Object.freeze({
  placement: PLACEMENT_KEY,
  confirmation: CONFIRMATION_KEY,
});
