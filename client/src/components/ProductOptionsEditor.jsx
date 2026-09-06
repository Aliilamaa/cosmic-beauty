import CurrencyInput from "./CurrencyInput.jsx";

function TrashIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.7 4.2h10.6" />
      <path d="M6.3 4.2V2.8h3.4v1.4" />
      <path d="M4.3 4.2l.6 8.2c0 .5.4.9.9.9h4.4c.5 0 .9-.4.9-.9l.6-8.2" />
    </svg>
  );
}

function createOptionType() {
  return {
    id: crypto.randomUUID(),
    name: "",
    displayOrder: 0,
    isActive: true,
    values: [],
  };
}

function createOptionValue() {
  return {
    id: crypto.randomUUID(),
    value: "",
    displayOrder: 0,
    isActive: true,
    priceAdjustmentCents: 0,
  };
}

export default function ProductOptionsEditor({
  optionTypes,
  setOptionTypes,
  canDelete = false,
  onRequestDeleteType,
  onRequestDeleteValue,
  readOnly = false,
  issues = [],
}) {
  const activeTypeCount = optionTypes.filter(
    (type) => type.isActive !== false
  ).length;

  function updateType(index, patch) {
    setOptionTypes(
      optionTypes.map((type, itemIndex) =>
        itemIndex === index ? { ...type, ...patch } : type
      )
    );
  }

  function updateValue(typeIndex, valueIndex, patch) {
    const type = optionTypes[typeIndex];
    updateType(typeIndex, {
      values: type.values.map((value, itemIndex) =>
        itemIndex === valueIndex ? { ...value, ...patch } : value
      ),
    });
  }

  function removeUnsavedType(typeIndex) {
    setOptionTypes(optionTypes.filter((_type, index) => index !== typeIndex));
  }

  function removeUnsavedValue(typeIndex, valueIndex) {
    updateType(typeIndex, {
      values: optionTypes[typeIndex].values.filter(
        (_value, index) => index !== valueIndex
      ),
    });
  }

  return (
    <section className="modal-editor options-modal-editor">
      <div className="modal-section-head modal-section-toolbar">
        <span className="modal-count-chip">{activeTypeCount}/5 active</span>
        <div className="modal-section-head-actions">
          <button
            type="button"
            className="modal-add-button"
            aria-label="Add option"
            disabled={readOnly || activeTypeCount >= 5}
            onClick={() =>
              setOptionTypes([
                ...optionTypes,
                { ...createOptionType(), displayOrder: optionTypes.length },
              ])
            }
          >
            <span aria-hidden="true" className="modal-add-glyph">
              +
            </span>
            <span aria-hidden="true">Add option</span>
          </button>
        </div>
      </div>
      {activeTypeCount === 0 ? (
        <div className="modal-empty-state">
          <span className="modal-empty-icon" aria-hidden="true">
            ⚙
          </span>
          <p>No active customer-visible options.</p>
          <p className="modal-empty-hint">
            Add an option such as Size or Shade, then give it values to build
            variants from.
          </p>
        </div>
      ) : null}
      <div className="modal-card-list">
        {optionTypes.map((type, typeIndex) => {
          const activeValueCount = type.values.filter(
              (value) => value.isActive !== false
            ).length,
            typeLabel = type.name || `Option ${typeIndex + 1}`,
            typeArchived = type.isActive === false,
            typeInputId = `option-type-${type.id}`;
          const typeIssue = issues.find(
            (issue) =>
              issue.entity === "option" &&
              issue.entityId === type.id &&
              issue.field === "name"
          );
          return (
            <fieldset
              className={`option-card${typeIssue ? " invalid-card" : ""}${
                typeArchived ? " is-archived" : ""
              }`}
              key={type.id}
            >
              <legend className="visually-hidden">
                {typeLabel} {typeArchived ? "(Archived)" : ""}
              </legend>
              <div className="option-card-head">
                <div className="option-card-identity">
                  <div className="option-card-identity-text">
                    <p className="option-card-name" aria-hidden="true">
                      {typeLabel}
                    </p>
                    <div className="option-card-meta">
                      <span
                        className={`modal-state-chip ${
                          typeArchived ? "is-archived" : "is-active"
                        }`}
                      >
                        {typeArchived ? "Archived" : "Active"}
                      </span>
                      <span className="modal-count-chip">
                        {activeValueCount} active value
                        {activeValueCount === 1 ? "" : "s"}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="modal-row-actions">
                  <button
                    type="button"
                    className="modal-row-action is-lifecycle"
                    aria-label={
                      typeArchived ? "Reactivate option" : "Archive option"
                    }
                    title={
                      typeArchived ? "Reactivate option" : "Archive option"
                    }
                    disabled={
                      readOnly || (typeArchived && activeTypeCount >= 5)
                    }
                    onClick={() =>
                      updateType(
                        typeIndex,
                        typeArchived
                          ? { isActive: true }
                          : {
                              isActive: false,
                              values: type.values.map((value) => ({
                                ...value,
                                isActive: false,
                              })),
                            }
                      )
                    }
                  >
                    {typeArchived ? "Reactivate" : "Archive"}
                  </button>
                  {!type.createdAt && !readOnly ? (
                    <button
                      type="button"
                      className="modal-row-action modal-trash-action is-danger-soft"
                      aria-label="Remove option"
                      title="Remove option"
                      onClick={() => removeUnsavedType(typeIndex)}
                    >
                      <TrashIcon />
                    </button>
                  ) : canDelete && type.archivedAt ? (
                    <button
                      type="button"
                      className="modal-row-action is-danger-soft"
                      aria-label="Delete option"
                      onClick={() => onRequestDeleteType(type, typeIndex)}
                    >
                      Delete
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="option-type-field">
                <label htmlFor={typeInputId} className="field-label">
                  Option type
                </label>
                <input
                  id={typeInputId}
                  aria-describedby={
                    typeIssue ? `option-${type.id}-error` : undefined
                  }
                  maxLength="160"
                  value={type.name}
                  placeholder="e.g. Size"
                  disabled={readOnly}
                  aria-invalid={Boolean(typeIssue)}
                  data-error-key={`option:${type.id}:name`}
                  onChange={(event) =>
                    updateType(typeIndex, { name: event.target.value })
                  }
                />
                {typeIssue ? (
                  <small id={`option-${type.id}-error`} className="field-error">
                    {typeIssue.message}
                  </small>
                ) : null}
              </div>
              <section
                className="option-values-group"
                aria-label={`Values for ${typeLabel}`}
              >
                <div className="option-values-head">
                  <div className="option-values-head-text">
                    <h4>Values</h4>
                    <span className="option-values-count">
                      {activeValueCount}/100 active
                    </span>
                  </div>
                  <button
                    type="button"
                    className="modal-add-button modal-add-button-quiet"
                    aria-label="Add option value"
                    disabled={
                      readOnly || typeArchived || activeValueCount >= 100
                    }
                    onClick={() =>
                      updateType(typeIndex, {
                        values: [
                          ...type.values,
                          {
                            ...createOptionValue(),
                            displayOrder: type.values.length,
                          },
                        ],
                      })
                    }
                  >
                    <span aria-hidden="true" className="modal-add-glyph">
                      +
                    </span>
                    <span aria-hidden="true">Add value</span>
                  </button>
                </div>
                {type.values.length ? (
                  <p className="option-values-note">
                    Price adjustments are added to the product base price.
                  </p>
                ) : (
                  <p className="option-values-note">
                    No values yet. Add the first choice customers can pick.
                  </p>
                )}
                {type.values.map((value, valueIndex) => {
                  const valueLabel = value.value || `value ${valueIndex + 1}`,
                    valueArchived = value.isActive === false,
                    adjustmentHelpId = `adjustment-help-${value.id}`,
                    valueIssue = issues.find(
                      (issue) =>
                        issue.entity === "optionValue" &&
                        issue.entityId === value.id &&
                        issue.field === "value"
                    );
                  return (
                    <div
                      className={`option-value-row${
                        valueArchived ? " is-archived" : ""
                      }`}
                      key={value.id}
                    >
                      <label className="option-value-field">
                        <span className="field-label">Option value</span>
                        <input
                          aria-label={`${typeLabel} value ${valueIndex + 1}`}
                          aria-describedby={
                            valueIssue
                              ? `option-value-${value.id}-error`
                              : undefined
                          }
                          maxLength="160"
                          value={value.value}
                          disabled={readOnly || valueArchived}
                          aria-invalid={Boolean(valueIssue)}
                          data-error-key={`optionValue:${value.id}:value`}
                          onChange={(event) =>
                            updateValue(typeIndex, valueIndex, {
                              value: event.target.value,
                            })
                          }
                        />
                        {valueIssue ? (
                          <small
                            id={`option-value-${value.id}-error`}
                            className="field-error"
                          >
                            {valueIssue.message}
                          </small>
                        ) : null}
                      </label>
                      <label className="option-adjustment-field">
                        <span className="field-label">
                          Price adjustment (optional)
                        </span>
                        <span className="option-price-control">
                          <CurrencyInput
                            key={`${value.id}-adjustment-${value.version ?? "new"}`}
                            label={`Price adjustment for ${valueLabel}`}
                            describedBy={adjustmentHelpId}
                            optional
                            allowZero
                            value={value.priceAdjustmentCents ?? 0}
                            disabled={readOnly || valueArchived}
                            onChange={(priceAdjustmentCents) =>
                              updateValue(typeIndex, valueIndex, {
                                priceAdjustmentCents:
                                  priceAdjustmentCents === null
                                    ? 0
                                    : priceAdjustmentCents,
                              })
                            }
                          />
                          <span
                            className="option-price-currency"
                            aria-hidden="true"
                          >
                            USD
                          </span>
                        </span>
                        {/* The same guidance as before, still the control's
                            accessible description. It is shown once above the
                            list rather than repeated under every row. */}
                        <small
                          id={adjustmentHelpId}
                          className="visually-hidden"
                        >
                          Added to the product base price. Blank or zero adds
                          nothing; negative amounts are not allowed.
                        </small>
                      </label>
                      <span
                        className={`status-chip ${
                          valueArchived ? "status-archived" : "status-active"
                        }`}
                      >
                        {valueArchived ? "Archived" : "Active"}
                      </span>
                      <div className="modal-row-actions option-value-actions">
                        <button
                          type="button"
                          className="modal-row-action is-lifecycle"
                          aria-label={
                            valueArchived ? "Reactivate value" : "Archive value"
                          }
                          title={
                            valueArchived ? "Reactivate value" : "Archive value"
                          }
                          disabled={
                            readOnly ||
                            typeArchived ||
                            (valueArchived && activeValueCount >= 100)
                          }
                          onClick={() =>
                            updateValue(typeIndex, valueIndex, {
                              isActive: valueArchived,
                            })
                          }
                        >
                          {valueArchived ? "Reactivate" : "Archive"}
                        </button>
                        {!value.createdAt && !readOnly ? (
                          <button
                            type="button"
                            className="modal-row-action modal-trash-action is-danger-soft"
                            aria-label="Remove value"
                            title="Remove value"
                            onClick={() =>
                              removeUnsavedValue(typeIndex, valueIndex)
                            }
                          >
                            <TrashIcon />
                          </button>
                        ) : canDelete && value.archivedAt ? (
                          <button
                            type="button"
                            className="modal-row-action is-danger-soft"
                            aria-label="Delete value"
                            onClick={() =>
                              onRequestDeleteValue(
                                type,
                                value,
                                typeIndex,
                                valueIndex
                              )
                            }
                          >
                            Delete
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </section>
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}
