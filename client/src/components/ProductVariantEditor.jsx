import CurrencyInput from "./CurrencyInput.jsx";
import {
  calculateRegularPricePreview,
  centsToDollars,
} from "../utils/catalogForm.js";

function combinationKey(variant, activeTypes) {
  const selected = activeTypes.map((type) =>
    type.values.find(
      (value) =>
        value.isActive !== false && variant.optionValueIds.includes(value.id)
    )
  );
  return selected.every(Boolean)
    ? selected
        .map((value) => value.id)
        .sort()
        .join(",")
    : null;
}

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
    ),
    validCombinationCount = activeTypes.length
      ? activeTypes.reduce(
          (total, type) =>
            Math.min(
              501,
              total *
                type.values.filter((value) => value.isActive !== false).length
            ),
          1
        )
      : 0,
    occupiedCombinations = new Set(
      activeVariants
        .map((variant) => combinationKey(variant, activeTypes))
        .filter(Boolean)
    ),
    combinationsExhausted =
      validCombinationCount > 0 &&
      occupiedCombinations.size >= validCombinationCount,
    addDisabledReason = readOnly
      ? "Variations cannot be added while this product is read-only."
      : structureReadOnly
        ? "Return this product to Draft to add Variations."
        : validCombinationCount === 0
          ? "Add an active value to every active Option before adding a Variation."
          : activeVariants.length >= 500
            ? "The 500 active Variation limit has been reached."
            : combinationsExhausted
              ? "Every active option combination already has a Variation."
              : "";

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
    <section className="modal-editor variants-modal-editor">
      <div className="modal-section-head modal-section-toolbar">
        <div className="variant-toolbar-summary">
          <span className="modal-count-chip">{activeVariants.length} active</span>
        </div>
        <div className="modal-section-head-actions">
          <button
            type="button"
            className="modal-add-button"
            aria-label="Add variation"
            disabled={Boolean(addDisabledReason)}
            aria-describedby={
              addDisabledReason ? "variation-add-disabled-reason" : undefined
            }
            onClick={add}
          >
            <span aria-hidden="true" className="modal-add-glyph">
              +
            </span>
            <span aria-hidden="true">Add variation</span>
          </button>
        </div>
      </div>
      {addDisabledReason ? (
        <p
          id="variation-add-disabled-reason"
          className="modal-status-note variation-add-disabled-reason"
        >
          {addDisabledReason}
        </p>
      ) : null}
      <details className="modal-disclosure">
        <summary>Advanced automatic pricing</summary>
        <div className="modal-disclosure-body">
          <p className="field-help">
            Optional. Leave the calculation basis blank when every Variation has
            its own price.
          </p>
          <CurrencyInput
            label="Automatic pricing calculation basis (USD)"
            optional
            value={basePriceCents}
            onChange={onBasePriceChange}
          />
        </div>
      </details>
      {activeTypes.length === 0 && !variants.length ? (
        <div className="modal-empty-state">
          <span className="modal-empty-icon" aria-hidden="true">
            ⧉
          </span>
          <p>Add an Option first if this product has different versions.</p>
          <p className="modal-empty-hint">
            Variations are built from option values, so options come first.
          </p>
        </div>
      ) : null}
      <div className="modal-card-list">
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
            combinationLabel =
              selectedValues.join(" · ") ||
              (variant.isDefault
                ? "Legacy variation with no options"
                : "No option selections"),
            pricingHelpId = `pricing-help-${variant.id || index}`,
            calculatedStatusId = `calculated-price-${variant.id || index}`,
            reactivationWouldDuplicateLegacyVariant =
              !isActive &&
              activeTypes.length === 0 &&
              activeVariants.length >= 1,
            reactivationWouldExceedLimit =
              !isActive && activeVariants.length >= 500,
            variantIssues = issues.filter(
              (issue) =>
                issue.entity === "variation" && issue.entityId === variant.id
            ),
            issue = (field) =>
              variantIssues.find((item) => item.field === field) ?? null;
          const variantTitle = variant.sku || `Variation ${index + 1}`;
          return (
            <fieldset
              className={`variant-card${variantIssues.length ? " invalid-card" : ""}${
                disabled ? " is-archived" : ""
              }`}
              key={variant.id || index}
            >
              <legend className="visually-hidden">
                {variant.sku || `Variation ${index + 1}`}{" "}
                {disabled ? "(Archived)" : ""}
              </legend>
              <div className="variant-card-head">
                <div className="variant-card-identity">
                  <div className="variant-card-identity-text">
                    <p className="variant-card-name" aria-hidden="true">
                      {combinationLabel}
                    </p>
                    <div className="variant-card-meta">
                      <span className="variant-card-sku">
                        {variant.sku ? `SKU ${variant.sku}` : variantTitle}
                      </span>
                      <span
                        className={`modal-state-chip ${
                          disabled ? "is-archived" : "is-active"
                        }`}
                      >
                        {disabled ? "Archived" : "Active"}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="modal-row-actions">
                  <button
                    type="button"
                    className="modal-row-action is-lifecycle"
                    disabled={
                      readOnly ||
                      structureReadOnly ||
                      reactivationWouldDuplicateLegacyVariant ||
                      reactivationWouldExceedLimit
                    }
                    aria-label={`${isActive ? "Archive" : "Reactivate"} Variation ${variant.sku || index + 1}`}
                    title={
                      isActive ? "Archive Variation" : "Reactivate Variation"
                    }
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
                    {isActive ? "Archive" : "Reactivate"}
                  </button>
                  {canDelete &&
                  (!structureReadOnly || !isActive || readOnly) ? (
                    <button
                      type="button"
                      className="modal-row-action is-danger-soft"
                      aria-label={`Delete Variation ${variant.sku || index + 1}`}
                      title="Delete Variation"
                      onClick={() => onRequestDelete(variant, index)}
                    >
                      Delete
                    </button>
                  ) : null}
                </div>
              </div>
              {variantIssues.length ? (
                <p className="field-error">
                  {variantIssues.map((item) => item.message).join(" ")}
                </p>
              ) : null}
              <div className="variant-meta-strip">
                {calculatedPrice !== null ? (
                  <div
                    className="variant-meta variant-calculated-price"
                    id={calculatedStatusId}
                    aria-live="polite"
                    aria-atomic="true"
                  >
                    <span className="variant-meta-label">
                      Calculated regular price
                    </span>
                    <output className="variant-meta-value">
                      USD {centsToDollars(calculatedPrice)}
                    </output>
                  </div>
                ) : null}
                <div className="variant-meta">
                  <span className="variant-meta-label">Pricing mode</span>
                  <span
                    className={`variant-meta-value ${isOverridden ? "manual-mode" : "automatic-mode"}`}
                  >
                    {isOverridden ? "Manual override" : "Automatic"}
                  </span>
                </div>
              </div>
              {activeTypes.length > 0 ? (
                <fieldset className="variant-option-selections">
                  <legend>Option selections</legend>
                  <div className="variant-selection-grid">
                    {activeTypes.map((type) => {
                      const typeLabel = type.name || "Option";
                      return (
                        <label key={type.id} className="variant-field">
                          <span className="field-label">{typeLabel}</span>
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
                                      !type.values.some(
                                        (value) => value.id === id
                                      )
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
                  </div>
                </fieldset>
              ) : null}
              <div className="variant-field-grid">
                <label className="variant-field variant-sku-field">
                  <span className="field-label">SKU</span>
                  <input
                    required={isActive}
                    minLength="2"
                    maxLength="64"
                    pattern="[A-Za-z0-9._-]+"
                    disabled={readOnly || disabled || variant.skuLocked}
                    value={variant.sku}
                    aria-invalid={Boolean(issue("sku"))}
                    data-error-key={`variation:${variant.id}:sku`}
                    onChange={(event) =>
                      update(index, { sku: event.target.value })
                    }
                  />
                </label>
                <div className="variant-price-control">
                  <label className="variant-field variant-regular-price">
                    <span className="field-label">
                      Regular price (USD)
                    </span>
                    <CurrencyInput
                      key={`${variant.id || index}-regular-${variant.version ?? "new"}`}
                      label={`Regular price for ${variant.sku || `Variation ${index + 1}`}`}
                      describedBy={`${pricingHelpId}${calculatedPrice !== null ? ` ${calculatedStatusId}` : ""}`}
                      value={
                        isOverridden
                          ? variant.regularPriceCents
                          : calculatedPrice
                      }
                      disabled={readOnly || disabled}
                      onChange={(regularPriceCents) =>
                        update(index, {
                          regularPriceCents,
                          isRegularPriceOverridden: true,
                        })
                      }
                    />
                    <small id={pricingHelpId} className="visually-hidden">
                      {isOverridden
                        ? "Manual override: dependency changes update the calculated suggestion without replacing this price."
                        : "Automatic: this price follows the calculated regular price. Editing it creates a manual override."}
                    </small>
                  </label>
                  {isOverridden ? (
                    <button
                      type="button"
                      className="secondary compact-button variant-reset-price"
                      disabled={
                        readOnly || disabled || calculatedPrice === null
                      }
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
                <label className="variant-field variant-sale-price-field">
                  <span className="field-label">Sale price (optional)</span>
                  <CurrencyInput
                    key={`${variant.id || index}-sale-${variant.version ?? "new"}`}
                    label={`Sale price for ${variant.sku || `Variation ${index + 1}`}`}
                    optional
                    value={variant.salePriceCents}
                    invalid={Boolean(issue("salePriceCents"))}
                    errorKey={`variation:${variant.id}:salePriceCents`}
                    disabled={readOnly || disabled}
                    onChange={(salePriceCents) =>
                      update(index, { salePriceCents })
                    }
                  />
                </label>
                <label className="variant-field variant-gallery-field">
                  <span className="field-label">Gallery image (optional)</span>
                  <select
                    disabled={readOnly || disabled}
                    value={variant.galleryImageId || ""}
                    onChange={(event) =>
                      update(index, {
                        galleryImageId: event.target.value || null,
                      })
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
                {stockAllocations && isActive ? (
                  <label className="variant-field variant-stock-field">
                    <span className="field-label">
                      Starting stock for{" "}
                      {variant.sku || `Variation ${index + 1}`}
                    </span>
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
              </div>
            </fieldset>
          );
        })}
      </div>
      {stockAllocations ? (
        <p className="modal-status-note" role="status" aria-live="polite">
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
        <p className="modal-status-note">
          No active Variations. Reactivate a Variation or use Remove all
          Variations.
        </p>
      ) : null}
    </section>
  );
}
