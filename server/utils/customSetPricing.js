import { AppError } from "./appError.js";
import { MAX_PRICE_CENTS } from "./pricing.js";

export const CUSTOM_SET_PRICING_MODES = new Set([
  "automatic",
  "discount",
  "manual",
]);

function invalid(message) {
  throw new AppError(422, message, "CATALOG_VALIDATION_ERROR");
}

export function validateCustomSetPricing(input) {
  const mode = String(input?.mode ?? "automatic")
    .trim()
    .toLowerCase();
  if (!CUSTOM_SET_PRICING_MODES.has(mode))
    invalid("Custom Set pricing mode is invalid");
  const discountBasisPoints = input?.discountBasisPoints ?? null;
  const manualPriceCents = input?.manualPriceCents ?? null;
  if (
    mode === "discount" &&
    (!Number.isInteger(discountBasisPoints) ||
      discountBasisPoints < 1 ||
      discountBasisPoints > 9999)
  )
    invalid("Discount must be between 0.01% and 99.99%");
  if (
    mode === "manual" &&
    (!Number.isSafeInteger(manualPriceCents) ||
      manualPriceCents < 1 ||
      manualPriceCents > MAX_PRICE_CENTS)
  )
    invalid("Manual Custom Set price must be positive");
  return {
    mode,
    discountBasisPoints: mode === "discount" ? discountBasisPoints : null,
    manualPriceCents: mode === "manual" ? manualPriceCents : null,
  };
}

export function priceCustomSet(componentTotalCents, pricing) {
  if (
    !Number.isSafeInteger(componentTotalCents) ||
    componentTotalCents < 1 ||
    componentTotalCents > MAX_PRICE_CENTS
  )
    invalid("Calculated Custom Set component total is invalid");
  const value = validateCustomSetPricing(pricing);
  if (value.mode === "manual") return value.manualPriceCents;
  if (value.mode === "automatic") return componentTotalCents;
  const numerator =
    BigInt(componentTotalCents) * BigInt(10000 - value.discountBasisPoints) +
    5000n;
  const discounted = numerator / 10000n;
  if (discounted < 1n || discounted > BigInt(MAX_PRICE_CENTS))
    invalid("Discounted Custom Set price is invalid");
  return Number(discounted);
}

export function customSetPriceRange(
  groups,
  pricing,
  { availableOnly = false } = {}
) {
  let minimum = 0;
  let maximum = 0;
  for (const group of groups) {
    const prices = group.choices
      .filter((choice) => !availableOnly || choice.available)
      .map((choice) => choice.effectivePriceCents)
      .filter((price) => Number.isSafeInteger(price) && price > 0);
    if (!prices.length) return null;
    minimum += Math.min(...prices) * group.requiredQuantity;
    maximum += Math.max(...prices) * group.requiredQuantity;
    if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum))
      invalid("Calculated Custom Set price range is too large");
  }
  return {
    calculatedMinimumCents: minimum,
    calculatedMaximumCents: maximum,
    minimumPriceCents: priceCustomSet(minimum, pricing),
    maximumPriceCents: priceCustomSet(maximum, pricing),
  };
}
