import { AppError } from "./appError.js";

export const MAX_PRICE_CENTS = 2_147_483_647;

function pricingError(message) {
  throw new AppError(422, message, "CATALOG_VALIDATION_ERROR");
}

export function validateBasePriceCents(value) {
  if (value === null || value === undefined || value === "") return null;
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_PRICE_CENTS)
    pricingError(
      "Base price must be a positive integer amount in USD cents when provided"
    );
  return value;
}

export function validatePriceAdjustmentCents(value) {
  if (value === null || value === undefined || value === "") return 0;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_PRICE_CENTS)
    pricingError(
      "Price adjustment must be a non-negative integer amount in USD cents"
    );
  return value;
}

export function calculateVariantRegularPriceCents(
  basePriceCents,
  priceAdjustmentsCents
) {
  const basePrice = validateBasePriceCents(basePriceCents);
  if (basePrice === null)
    pricingError("Base price is required to calculate a variant price");
  if (!Array.isArray(priceAdjustmentsCents))
    pricingError("Variant price adjustments must be an array");

  const calculatedPrice = priceAdjustmentsCents.reduce(
    (total, adjustment) =>
      total + BigInt(validatePriceAdjustmentCents(adjustment)),
    BigInt(basePrice)
  );
  if (calculatedPrice < 1n || calculatedPrice > BigInt(MAX_PRICE_CENTS))
    pricingError(
      "Calculated variant regular price is outside the allowed range"
    );
  return Number(calculatedPrice);
}
