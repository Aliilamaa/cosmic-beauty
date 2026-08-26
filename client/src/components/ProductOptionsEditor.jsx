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
        ).length;
        return (
          <fieldset className="option-card" key={type.id}>
            <legend>
              {type.name || `Option ${typeIndex + 1}`}{" "}
              {type.isActive !== false ? "" : "(Archived)"}
            </legend>
            <label>
              Option name
              <input
                maxLength="160"
                value={type.name}
                placeholder="Shade, Size, Scent…"
                onChange={(event) =>
                  updateType(typeIndex, { name: event.target.value })
                }
              />
            </label>
            <div className="action-list">
              <button
                className="secondary"
                aria-label={`Move ${type.name || `option ${typeIndex + 1}`} earlier`}
                disabled={typeIndex === 0}
                onClick={() =>
                  setOptionTypes(moveItem(optionTypes, typeIndex, -1))
                }
              >
                Earlier
              </button>
              <button
                className="secondary"
                aria-label={`Move ${type.name || `option ${typeIndex + 1}`} later`}
                disabled={typeIndex === optionTypes.length - 1}
                onClick={() =>
                  setOptionTypes(moveItem(optionTypes, typeIndex, 1))
                }
              >
                Later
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
            <div className="section-heading nested-heading">
              <strong>
                Values <small>({activeValueCount}/100 active)</small>
              </strong>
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
            {type.values.map((value, valueIndex) => (
              <div className="repeat-row" key={value.id}>
                <input
                  aria-label={`${type.name || `Option ${typeIndex + 1}`} value ${valueIndex + 1}`}
                  maxLength="160"
                  value={value.value}
                  disabled={type.isActive === false}
                  onChange={(event) =>
                    updateValue(typeIndex, valueIndex, {
                      value: event.target.value,
                    })
                  }
                />
                <span>{value.isActive !== false ? "Active" : "Archived"}</span>
                <div className="action-list">
                  <button
                    className="secondary"
                    aria-label={`Move ${value.value || `value ${valueIndex + 1}`} earlier`}
                    disabled={valueIndex === 0}
                    onClick={() =>
                      updateType(typeIndex, {
                        values: moveItem(type.values, valueIndex, -1),
                      })
                    }
                  >
                    Earlier
                  </button>
                  <button
                    className="secondary"
                    aria-label={`Move ${value.value || `value ${valueIndex + 1}`} later`}
                    disabled={valueIndex === type.values.length - 1}
                    onClick={() =>
                      updateType(typeIndex, {
                        values: moveItem(type.values, valueIndex, 1),
                      })
                    }
                  >
                    Later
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
            ))}
          </fieldset>
        );
      })}
    </section>
  );
}
