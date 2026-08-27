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

export default function ProductOptionsEditor({ optionTypes, setOptionTypes }) {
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
          Customer-visible options <small>({activeTypeCount}/5 active)</small>
        </h3>
        <button
          className="secondary"
          disabled={activeTypeCount >= 5}
          onClick={() =>
            setOptionTypes([
              ...optionTypes,
              { ...createOptionType(), displayOrder: optionTypes.length },
            ])
          }
        >
          Add option type
        </button>
      </div>
      {activeTypeCount === 0 ? (
        <p>
          No visible options. Exactly one active Default variant is required.
        </p>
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
        return (
          <fieldset className="option-card" key={type.id}>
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
                aria-describedby={typeHelpId}
                maxLength="160"
                value={type.name}
                placeholder="Weight…"
                onChange={(event) =>
                  updateType(typeIndex, { name: event.target.value })
                }
              />
            </div>
            <div className="action-list">
              <button
                className="secondary move-button"
                aria-label={`Move ${typeLabel} up`}
                title="Move up"
                disabled={typeIndex === 0}
                onClick={() =>
                  setOptionTypes(moveItem(optionTypes, typeIndex, -1))
                }
              >
                <span aria-hidden="true">↑</span>
              </button>
              <button
                className="secondary move-button"
                aria-label={`Move ${typeLabel} down`}
                title="Move down"
                disabled={typeIndex === optionTypes.length - 1}
                onClick={() =>
                  setOptionTypes(moveItem(optionTypes, typeIndex, 1))
                }
              >
                <span aria-hidden="true">↓</span>
              </button>
              <button
                className="secondary"
                disabled={type.isActive === false && activeTypeCount >= 5}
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
                  disabled={type.isActive === false || activeValueCount >= 100}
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
                  adjustmentHelpId = `adjustment-help-${value.id}`;
                return (
                  <div className="repeat-row option-value-row" key={value.id}>
                    <label className="option-value-field">
                      Value {valueIndex + 1}
                      <input
                        aria-label={`${typeLabel} value ${valueIndex + 1}`}
                        aria-describedby={valuesHelpId}
                        maxLength="160"
                        value={value.value}
                        disabled={type.isActive === false}
                        onChange={(event) =>
                          updateValue(typeIndex, valueIndex, {
                            value: event.target.value,
                          })
                        }
                      />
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
                        disabled={type.isActive === false}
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
                        disabled={valueIndex === 0}
                        onClick={() =>
                          updateType(typeIndex, {
                            values: moveItem(type.values, valueIndex, -1),
                          })
                        }
                      >
                        <span aria-hidden="true">↑</span>
                      </button>
                      <button
                        className="secondary move-button"
                        aria-label={`Move ${valueLabel} down within ${typeLabel}`}
                        title="Move down"
                        disabled={valueIndex === type.values.length - 1}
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
