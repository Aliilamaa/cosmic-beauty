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
  onBasePriceChange = null,
  canDelete = false,
  onRequestDelete,
  structureReadOnly = false,
  readOnly = false,
  stockAllocations = null,
  onStockAllocationChange = null,
  sourceStockQuantity = 0,
  issues = [],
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
        isRegularPriceOverridden: basePriceCents === null,
        salePriceCents: null,
        lowStockThreshold: null,
        galleryImageId: null,
        isDefault: false,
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
        <h3>Variations</h3>
        <button
          type="button"
          className="secondary compact-add-button"
          aria-label="Add variation"
          disabled={
            readOnly ||
            structureReadOnly ||
            activeTypes.length === 0 ||
            activeVariants.length >= 500 ||
            (activeTypes.length === 0 && activeVariants.length >= 1)
          }
          onClick={add}
        >
          <span aria-hidden="true">+</span>
        </button>
      </div>
      <details className="panel-subsection">
        <summary>Advanced automatic pricing</summary>
        <p className="block-muted">
          Optional. Leave the calculation basis blank when every Variation has
          its own price.
        </p>
        <CurrencyInput
          label="Automatic pricing calculation basis (USD)"
          optional
          value={basePriceCents}
          onChange={onBasePriceChange}
        />
      </details>
      {activeTypes.length === 0 && !variants.length ? (
        <p>Add an Option first if this product has different versions.</p>
      ) : null}
      {variants.map((variant, index) => {
        const isActive = variant.isActive !== false,
          disabled = !isActive,
          isOverridden = variant.isRegularPriceOverridden !== false,
          calculatedPrice = calculateRegularPricePreview(
            basePriceCents,
            optionTypes,
            variant.optionValueIds
          ),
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
          reactivationWouldDuplicateLegacyVariant =
            !isActive && activeTypes.length === 0 && activeVariants.length >= 1,
          reactivationWouldExceedLimit =
            !isActive && activeVariants.length >= 500,
          variantIssues = issues.filter(
            (issue) =>
              issue.entity === "variation" && issue.entityId === variant.id
          ),
          issue = (field) =>
            variantIssues.find((item) => item.field === field) ?? null;
        return (
          <fieldset
            className={`variant-card${variantIssues.length ? " invalid-card" : ""}`}
            key={variant.id || index}
          >
            <legend>
              {variant.sku || `Variation ${index + 1}`}{" "}
              {disabled ? "(Archived)" : ""}
            </legend>
            {variantIssues.length ? (
              <p className="field-error">
                {variantIssues.map((item) => item.message).join(" ")}
              </p>
            ) : null}
            <label>
              SKU
              <input
                required={isActive}
                minLength="2"
                maxLength="64"
                pattern="[A-Za-z0-9._-]+"
                disabled={readOnly || disabled || variant.skuLocked}
                value={variant.sku}
                aria-invalid={Boolean(issue("sku"))}
                data-error-key={`variation:${variant.id}:sku`}
                onChange={(event) => update(index, { sku: event.target.value })}
              />
            </label>
            <div className="variant-selection-summary">
              <strong>Selected option values</strong>
              <span>
                {selectedValues.join(" · ") ||
                  (variant.isDefault
                    ? "Legacy Variation with no Options"
                    : "No option selections")}
              </span>
            </div>
            {calculatedPrice !== null ? (
              <div
                className="variant-calculated-price"
                id={calculatedStatusId}
                aria-live="polite"
                aria-atomic="true"
              >
                <strong>Calculated regular price</strong>
                <output>${centsToDollars(calculatedPrice)}</output>
              </div>
            ) : null}
            <label className="variant-regular-price">
              Effective / regular price (USD)
              <CurrencyInput
                key={`${variant.id || index}-regular-${variant.version ?? "new"}`}
                label={`Regular price for ${variant.sku || `Variation ${index + 1}`}`}
                describedBy={`${pricingHelpId}${calculatedPrice !== null ? ` ${calculatedStatusId}` : ""}`}
                value={
                  isOverridden ? variant.regularPriceCents : calculatedPrice
                }
                disabled={readOnly || disabled}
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
                  disabled={readOnly || disabled || calculatedPrice === null}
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
                label={`Sale price for ${variant.sku || `Variation ${index + 1}`}`}
                optional
                value={variant.salePriceCents}
                invalid={Boolean(issue("salePriceCents"))}
                errorKey={`variation:${variant.id}:salePriceCents`}
                disabled={readOnly || disabled}
                onChange={(salePriceCents) => update(index, { salePriceCents })}
              />
            </label>
            <label>
              Gallery image (optional)
              <select
                disabled={readOnly || disabled}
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
                        disabled={readOnly || disabled}
                        value={
                          variant.optionValueIds.find((id) =>
                            type.values.some((value) => value.id === id)
                          ) || ""
                        }
                        aria-invalid={Boolean(issue("optionValueIds"))}
                        data-error-key={`variation:${variant.id}:optionValueIds`}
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
            {stockAllocations && isActive ? (
              <label>
                Starting stock for {variant.sku || `Variation ${index + 1}`}
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={stockAllocations[variant.id] ?? ""}
                  aria-invalid={issues.some(
                    (item) => item.field === "stockAllocations"
                  )}
                  data-error-key="variations::stockAllocations"
                  onChange={(event) =>
                    onStockAllocationChange?.(
                      variant.id,
                      event.target.value === ""
                        ? ""
                        : Number(event.target.value)
                    )
                  }
                />
              </label>
            ) : null}
            <button
              className="secondary"
              disabled={
                readOnly ||
                structureReadOnly ||
                reactivationWouldDuplicateLegacyVariant ||
                reactivationWouldExceedLimit
              }
              aria-label={`${isActive ? "Archive" : "Reactivate"} Variation ${variant.sku || index + 1}`}
              onClick={() =>
                update(index, {
                  isActive: !isActive,
                  isDefault:
                    !isActive && activeTypes.length > 0
                      ? false
                      : variant.isDefault,
                })
              }
            >
              {isActive ? "Archive Variation" : "Reactivate Variation"}
            </button>
            {canDelete && (!structureReadOnly || !isActive || readOnly) ? (
              <button
                type="button"
                className="danger"
                aria-label={`Delete Variation ${variant.sku || index + 1}`}
                onClick={() => onRequestDelete(variant, index)}
              >
                Delete Variation
              </button>
            ) : null}
          </fieldset>
        );
      })}
      {stockAllocations ? (
        <p role="status" aria-live="polite">
          {(() => {
            const assigned = activeVariants.reduce((sum, variant) => {
              const quantity = stockAllocations[variant.id];
              return (
                sum +
                (Number.isInteger(quantity) && quantity >= 0 ? quantity : 0)
              );
            }, 0);
            return sourceStockQuantity > 0
              ? `${assigned} of ${sourceStockQuantity} units assigned`
              : `${assigned} units of starting stock assigned`;
          })()}
        </p>
      ) : null}
      {activeVariants.length === 0 && variants.length > 0 ? (
        <p>
          No active Variations. Reactivate a Variation or use Remove all
          Variations.
        </p>
      ) : null}
    </section>
  );
}
