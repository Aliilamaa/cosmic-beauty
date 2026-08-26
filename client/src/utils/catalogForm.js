export const emptyProduct = {
  name: "",
  slug: "",
  brandId: "",
  categoryId: "",
  description: "",
  ingredients: "",
  howToUse: "",
  warnings: "",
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
  const normalized = String(value).trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [dollars, fraction = ""] = normalized.split("."),
    cents = BigInt(dollars) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents <= 0n || cents > 2_147_483_647n) return null;
  return Number(cents);
}
export function centsToDollars(value) {
  return Number.isInteger(value) ? (value / 100).toFixed(2) : "";
}
export function createRequestId() {
  return crypto.randomUUID();
}
