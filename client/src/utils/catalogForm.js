export const emptyProduct = {
  name: "",
  slug: "",
  brandId: "",
  categoryId: "",
  description: "",
  ingredients: "",
  howToUse: "",
  warnings: "",
  basePriceCents: null,
  isFeatured: false,
};
export function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
export function dollarsToCents(value) {
  return parseDollarsToCents(value, false);
}
export function dollarsToNonnegativeCents(value) {
  return parseDollarsToCents(value, true);
}
function parseDollarsToCents(value, allowZero) {
  const normalized = String(value).trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [dollars, fraction = ""] = normalized.split("."),
    cents = BigInt(dollars) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents < (allowZero ? 0n : 1n) || cents > 2_147_483_647n) return null;
  return Number(cents);
}
export function centsToDollars(value) {
  if (!Number.isInteger(value)) return "";
  const dollars = Math.floor(value / 100),
    cents = String(value % 100).padStart(2, "0");
  return `${dollars}.${cents}`;
}
export function calculateRegularPricePreview(
  basePriceCents,
  optionTypes,
  optionValueIds
) {
  if (!Number.isInteger(basePriceCents) || basePriceCents <= 0) return null;
  const selectedIds = new Set(optionValueIds),
    adjustments = optionTypes.flatMap((type) =>
      type.values
        .filter((value) => selectedIds.has(value.id))
        .map((value) => value.priceAdjustmentCents ?? 0)
    );
  if (
    adjustments.some(
      (value) => !Number.isInteger(value) || value < 0 || value > 2_147_483_647
    )
  )
    return null;
  const calculated = adjustments.reduce(
    (total, adjustment) => total + adjustment,
    basePriceCents
  );
  return calculated <= 2_147_483_647 ? calculated : null;
}
export function createRequestId() {
  return crypto.randomUUID();
}
