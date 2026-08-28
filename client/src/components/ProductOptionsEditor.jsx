import CurrencyInput from "./CurrencyInput.jsx";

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

function moveItem(items, index, direction) {
  const next = [...items],
    target = index + direction;
  [next[index], next[target]] = [next[target], next[index]];
  return next.map((item, displayOrder) => ({ ...item, displayOrder }));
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

  return (
    <section>
      <div className="section-heading">
        <h3>
          Options <small>({activeTypeCount}/5 active)</small>
        </h3>
        <button
          className="secondary"
          disabled={readOnly || activeTypeCount >= 5}
          onClick={() =>
            setOptionTypes([
              ...optionTypes,
              { ...createOptionType(), displayOrder: optionTypes.length },
            ])
          }
        >
          Add Option
        </button>
      </div>
      {activeTypeCount === 0 ? (
        <p>No active customer-visible options.</p>
      ) : null}
      {optionTypes.map((type, typeIndex) => {
        const activeValueCount = type.values.filter(
            (value) => value.isActive !== false
          ).length,
          typeLabel = type.name || `Option ${typeIndex + 1}`,
          typeInputId = `option-type-${type.id}`,
          typeHelpId = `option-type-help-${type.id}`,
          valuesHeadingId = `option-values-heading-${type.id}`,
          valuesHelpId = `option-values-help-${type.id}`;
        const typeIssue = issues.find(
          (issue) =>
            issue.entity === "option" &&
            issue.entityId === type.id &&
            issue.field === "name"
        );
        return (
          <fieldset
            className={`option-card${typeIssue ? " invalid-card" : ""}`}
            key={type.id}
          >
            <legend>
              {typeLabel} {type.isActive !== false ? "" : "(Archived)"}
            </legend>
            <div className="option-type-field">
              <label htmlFor={typeInputId}>Option type</label>
              <small id={typeHelpId} className="block-muted">
                Examples: Size, Shade, Weight, Flavor.
              </small>
              <input
                id={typeInputId}
                aria-describedby={`${typeHelpId}${typeIssue ? ` option-${type.id}-error` : ""}`}
                maxLength="160"
                value={type.name}
                placeholder="Weight…"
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
            <div className="action-list">
              <button
                className="secondary move-button"
                aria-label={`Move ${typeLabel} up`}
                title="Move up"
                disabled={readOnly || typeIndex === 0}
                onClick={() =>
                  setOptionTypes(moveItem(optionTypes, typeIndex, -1))
                }
              >
                <span aria-hidden="true">↑</span>
              </button>
              {canDelete &&
              ((!type.createdAt && !readOnly) || Boolean(type.archivedAt)) ? (
                <button
                  type="button"
                  className="danger"
                  onClick={() => onRequestDeleteType(type, typeIndex)}
                >
                  {type.createdAt ? "Delete option" : "Remove option"}
                </button>
              ) : null}
              <button
                className="secondary move-button"
                aria-label={`Move ${typeLabel} down`}
                title="Move down"
                disabled={readOnly || typeIndex === optionTypes.length - 1}
                onClick={() =>
                  setOptionTypes(moveItem(optionTypes, typeIndex, 1))
                }
              >
                <span aria-hidden="true">↓</span>
              </button>
              <button
                className="secondary"
                disabled={
                  readOnly || (type.isActive === false && activeTypeCount >= 5)
                }
                onClick={() =>
                  updateType(
                    typeIndex,
                    type.isActive === false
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
                {type.isActive !== false
                  ? "Archive option"
                  : "Reactivate option"}
              </button>
            </div>
            <section
              className="option-values-group"
              aria-labelledby={valuesHeadingId}
              aria-describedby={valuesHelpId}
            >
              <div className="section-heading nested-heading">
                <div>
                  <h4 id={valuesHeadingId}>
                    Values for {typeLabel}{" "}
                    <small>({activeValueCount}/100 active)</small>
                  </h4>
                  <p id={valuesHelpId} className="option-values-help">
                    Examples: Small / Medium / Large, 300g / 500g, Red / Pink
                  </p>
                </div>
                <button
                  className="secondary"
                  disabled={
                    readOnly ||
                    type.isActive === false ||
                    activeValueCount >= 100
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
                  Add value
                </button>
              </div>
              {type.values.map((value, valueIndex) => {
                const valueLabel = value.value || `value ${valueIndex + 1}`,
                  adjustmentHelpId = `adjustment-help-${value.id}`,
                  valueIssue = issues.find(
                    (issue) =>
                      issue.entity === "optionValue" &&
                      issue.entityId === value.id &&
                      issue.field === "value"
                  );
                return (
                  <div className="repeat-row option-value-row" key={value.id}>
                    <label className="option-value-field">
                      {(type.name || "").trim()
                        ? `${type.name.trim()} value`
                        : "Option value"}
                      <input
                        aria-label={`${typeLabel} value ${valueIndex + 1}`}
                        aria-describedby={`${valuesHelpId}${valueIssue ? ` option-value-${value.id}-error` : ""}`}
                        maxLength="160"
                        value={value.value}
                        disabled={readOnly || type.isActive === false}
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
                      Price adjustment (optional)
                      <CurrencyInput
                        key={`${value.id}-adjustment-${value.version ?? "new"}`}
                        label={`Price adjustment for ${valueLabel}`}
                        describedBy={adjustmentHelpId}
                        optional
                        allowZero
                        value={value.priceAdjustmentCents ?? 0}
                        disabled={readOnly || type.isActive === false}
                        onChange={(priceAdjustmentCents) =>
                          updateValue(typeIndex, valueIndex, {
                            priceAdjustmentCents:
                              priceAdjustmentCents === null
                                ? 0
                                : priceAdjustmentCents,
                          })
                        }
                      />
                      <small id={adjustmentHelpId} className="block-muted">
                        Added to the product base price. Blank or zero adds
                        nothing; negative amounts are not allowed.
                      </small>
                    </label>
                    <span>
                      {value.isActive !== false ? "Active" : "Archived"}
                    </span>
                    <div className="action-list">
                      <button
                        className="secondary move-button"
                        aria-label={`Move ${valueLabel} up within ${typeLabel}`}
                        title="Move up"
                        disabled={readOnly || valueIndex === 0}
                        onClick={() =>
                          updateType(typeIndex, {
                            values: moveItem(type.values, valueIndex, -1),
                          })
                        }
                      >
                        <span aria-hidden="true">↑</span>
                      </button>
                      {canDelete &&
                      ((!value.createdAt && !readOnly) ||
                        Boolean(value.archivedAt)) ? (
                        <button
                          type="button"
                          className="danger"
                          onClick={() =>
                            onRequestDeleteValue(
                              type,
                              value,
                              typeIndex,
                              valueIndex
                            )
                          }
                        >
                          {value.createdAt ? "Delete value" : "Remove value"}
                        </button>
                      ) : null}
                      <button
                        className="secondary move-button"
                        aria-label={`Move ${valueLabel} down within ${typeLabel}`}
                        title="Move down"
                        disabled={
                          readOnly || valueIndex === type.values.length - 1
                        }
                        onClick={() =>
                          updateType(typeIndex, {
                            values: moveItem(type.values, valueIndex, 1),
                          })
                        }
                      >
                        <span aria-hidden="true">↓</span>
                      </button>
                      <button
                        className="secondary"
                        disabled={
                          readOnly ||
                          type.isActive === false ||
                          (value.isActive === false && activeValueCount >= 100)
                        }
                        onClick={() =>
                          updateValue(typeIndex, valueIndex, {
                            isActive: value.isActive === false,
                          })
                        }
                      >
                        {value.isActive !== false
                          ? "Archive value"
                          : "Reactivate value"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          </fieldset>
        );
      })}
    </section>
  );
}
