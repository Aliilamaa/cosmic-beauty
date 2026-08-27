import CurrencyInput from "./CurrencyInput.jsx";
import {
  calculateRegularPricePreview,
  centsToDollars,
} from "../utils/catalogForm.js";

export default function ProductVariantEditor({
  optionTypes,
  variants,
  images = [],
  setVariants,
  basePriceCents = null,
}) {
  const activeTypes = optionTypes.filter((type) => type.isActive !== false),
    activeVariants = variants.filter((variant) => variant.isActive !== false),
    galleryImages = images.filter(
      (image) => !image.archivedAt && !image.purgedAt
    );

  function add() {
    setVariants([
      ...variants,
      {
        id: crypto.randomUUID(),
        sku: "",
        regularPriceCents: null,
        calculatedRegularPriceCents: null,
        isRegularPriceOverridden: false,
        salePriceCents: null,
        lowStockThreshold: null,
        galleryImageId: null,
        isDefault: activeTypes.length === 0,
        isActive: true,
        version: null,
        optionValueIds: [],
      },
    ]);
  }

  function update(index, patch) {
    setVariants(
      variants.map((variant, itemIndex) =>
        itemIndex === index ? { ...variant, ...patch } : variant
      )
    );
  }

  return (
    <section>
      <div className="section-heading">
        <h3>Sellable variants</h3>
        <button
          className="secondary"
          disabled={
            activeVariants.length >= 500 ||
            (activeTypes.length === 0 && activeVariants.length >= 1)
          }
          onClick={add}
        >
          Add variant
        </button>
      </div>
      {variants.map((variant, index) => {
        const isActive = variant.isActive !== false,
          disabled = !isActive,
          isOverridden = variant.isRegularPriceOverridden !== false,
          calculatedPrice = calculateRegularPricePreview(
            basePriceCents,
            optionTypes,
            variant.optionValueIds
          ),
          calculatedPriceText =
            calculatedPrice === null
              ? "Unavailable until the base price and adjustments are valid"
              : `$${centsToDollars(calculatedPrice)}`,
          selectedValues = optionTypes.flatMap((type) => {
            const selected = type.values.find((value) =>
              variant.optionValueIds.includes(value.id)
            );
            return selected
              ? [`${type.name || "Option"}: ${selected.value}`]
              : [];
          }),
          pricingHelpId = `pricing-help-${variant.id || index}`,
          calculatedStatusId = `calculated-price-${variant.id || index}`,
          onlyActiveDefault =
            activeTypes.length === 0 && isActive && activeVariants.length === 1,
          reactivationWouldDuplicateDefault =
            !isActive && activeTypes.length === 0 && activeVariants.length >= 1,
          reactivationWouldExceedLimit =
            !isActive && activeVariants.length >= 500;
        return (
          <fieldset className="variant-card" key={variant.id || index}>
            <legend>
              {variant.sku || `Variant ${index + 1}`}{" "}
              {disabled ? "(Archived)" : ""}
            </legend>
            <label>
              SKU
              <input
                required={isActive}
                minLength="2"
                maxLength="64"
                pattern="[A-Za-z0-9._-]+"
                disabled={
                  disabled || variant.skuLocked || variant.hasInventoryHistory
                }
                value={variant.sku}
                onChange={(event) => update(index, { sku: event.target.value })}
              />
            </label>
            <div className="variant-selection-summary">
              <strong>Selected option values</strong>
              <span>{selectedValues.join(" · ") || "Default variant"}</span>
            </div>
            <div
              className="variant-calculated-price"
              id={calculatedStatusId}
              aria-live="polite"
              aria-atomic="true"
            >
              <strong>Calculated regular price</strong>
              <output>{calculatedPriceText}</output>
            </div>
            <label className="variant-regular-price">
              Effective / regular price (USD)
              <CurrencyInput
                key={`${variant.id || index}-regular-${variant.version ?? "new"}`}
                label={`Regular price for ${variant.sku || `variant ${index + 1}`}`}
                describedBy={`${pricingHelpId} ${calculatedStatusId}`}
                value={
                  isOverridden ? variant.regularPriceCents : calculatedPrice
                }
                disabled={disabled}
                onChange={(regularPriceCents) =>
                  update(index, {
                    regularPriceCents,
                    isRegularPriceOverridden: true,
                  })
                }
              />
              <small id={pricingHelpId} className="block-muted">
                {isOverridden
                  ? "Manual override: dependency changes update the calculated suggestion without replacing this price."
                  : "Automatic: this price follows the calculated regular price. Editing it creates a manual override."}
              </small>
            </label>
            <div className="variant-pricing-mode">
              <strong>Pricing mode</strong>
              <span className={isOverridden ? "manual-mode" : "automatic-mode"}>
                {isOverridden ? "Manual override" : "Automatic"}
              </span>
              {isOverridden ? (
                <button
                  type="button"
                  className="secondary"
                  disabled={disabled || calculatedPrice === null}
                  onClick={() =>
                    update(index, {
                      regularPriceCents: calculatedPrice,
                      calculatedRegularPriceCents: calculatedPrice,
                      isRegularPriceOverridden: false,
                    })
                  }
                >
                  Reset to calculated price
                </button>
              ) : null}
            </div>
            <label>
              Sale price (optional)
              <CurrencyInput
                key={`${variant.id || index}-sale-${variant.version ?? "new"}`}
                label={`Sale price for ${variant.sku || `variant ${index + 1}`}`}
                optional
                value={variant.salePriceCents}
                disabled={disabled}
                onChange={(salePriceCents) => update(index, { salePriceCents })}
              />
            </label>
            <label>
              Low-stock override
              <input
                type="number"
                min="0"
                disabled={disabled}
                value={variant.lowStockThreshold ?? ""}
                onChange={(event) =>
                  update(index, {
                    lowStockThreshold:
                      event.target.value === ""
                        ? null
                        : Number(event.target.value),
                  })
                }
              />
            </label>
            <label>
              Gallery image (optional)
              <select
                disabled={disabled}
                value={variant.galleryImageId || ""}
                onChange={(event) =>
                  update(index, { galleryImageId: event.target.value || null })
                }
              >
                <option value="">No gallery image</option>
                {galleryImages.map((image, imageIndex) => (
                  <option key={image.id} value={image.id}>
                    {image.altText || `Image ${imageIndex + 1}`}
                  </option>
                ))}
              </select>
            </label>
            {activeTypes.length > 0 ? (
              <fieldset className="variant-option-selections">
                <legend>Option selections</legend>
                {activeTypes.map((type) => {
                  const typeLabel = type.name || "Option";
                  return (
                    <label key={type.id}>
                      {typeLabel}
                      <select
                        disabled={disabled}
                        value={
                          variant.optionValueIds.find((id) =>
                            type.values.some((value) => value.id === id)
                          ) || ""
                        }
                        onChange={(event) =>
                          update(index, {
                            isDefault: false,
                            optionValueIds: [
                              ...variant.optionValueIds.filter(
                                (id) =>
                                  !type.values.some((value) => value.id === id)
                              ),
                              event.target.value,
                            ].filter(Boolean),
                          })
                        }
                      >
                        <option value="">Select {typeLabel}</option>
                        {type.values
                          .filter((value) => value.isActive)
                          .map((value) => (
                            <option key={value.id} value={value.id}>
                              {value.value}
                            </option>
                          ))}
                      </select>
                    </label>
                  );
                })}
              </fieldset>
            ) : null}
            <button
              className="secondary"
              disabled={
                onlyActiveDefault ||
                reactivationWouldDuplicateDefault ||
                reactivationWouldExceedLimit
              }
              aria-label={`${isActive ? "Archive" : "Reactivate"} variant ${variant.sku || index + 1}`}
              onClick={() =>
                update(index, {
                  isActive: !isActive,
                  isDefault: !isActive
                    ? activeTypes.length === 0
                    : variant.isDefault,
                })
              }
            >
              {isActive ? "Archive variant" : "Reactivate variant"}
            </button>
          </fieldset>
        );
      })}
      {activeVariants.length === 0 ? (
        <p>Add or reactivate at least one sellable variant.</p>
      ) : null}
    </section>
  );
}
