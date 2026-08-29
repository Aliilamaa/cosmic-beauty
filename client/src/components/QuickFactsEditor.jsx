import { useState } from "react";

const withClientId = (fact) => ({
  ...fact,
  clientId: fact.clientId || fact.id || crypto.randomUUID(),
});

export default function QuickFactsEditor({
  items: controlledItems,
  setItems: setControlledItems,
  facts = [],
  onSave,
}) {
  const [localItems, setLocalItems] = useState(() => facts.map(withClientId)),
    [saving, setSaving] = useState(false);
  const items = controlledItems ?? localItems,
    setItems = setControlledItems ?? setLocalItems;
  function change(index, key, value) {
    setItems((current) =>
      current.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [key]: value } : item
      )
    );
  }

  function move(index, direction) {
    setItems((current) => {
      const next = [...current],
        target = index + direction;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  return (
    <section className="panel">
      <div className="section-heading">
        <h2>
          Quick Facts <small>({items.length}/20)</small>
        </h2>
        <button
          type="button"
          className="secondary compact-add-button"
          aria-label="Add fact"
          disabled={items.length >= 20}
          onClick={() =>
            setItems((current) => [
              ...current,
              withClientId({ label: "", value: "" }),
            ])
          }
        >
          <span aria-hidden="true">+</span>
        </button>
      </div>
      {items.map((item, index) => (
        <div className="repeat-row" key={item.clientId}>
          <input
            aria-label={`Fact ${index + 1} label`}
            placeholder="Label"
            maxLength="80"
            value={item.label}
            onChange={(event) => change(index, "label", event.target.value)}
          />
          <input
            aria-label={`Fact ${index + 1} value`}
            placeholder="Value"
            maxLength="500"
            value={item.value}
            onChange={(event) => change(index, "value", event.target.value)}
          />
          <div className="action-list">
            <button
              type="button"
              className="secondary move-button"
              aria-label={`Move fact ${index + 1} up`}
              disabled={index === 0}
              onClick={() => move(index, -1)}
            >
              <span aria-hidden="true">&#8593;</span>
            </button>
            <button
              type="button"
              className="secondary move-button"
              aria-label={`Move fact ${index + 1} down`}
              disabled={index === items.length - 1}
              onClick={() => move(index, 1)}
            >
              <span aria-hidden="true">&#8595;</span>
            </button>
            <button
              type="button"
              className="danger"
              aria-label={`Remove fact ${index + 1}`}
              onClick={() =>
                setItems((current) =>
                  current.filter((_, itemIndex) => itemIndex !== index)
                )
              }
            >
              Remove
            </button>
          </div>
        </div>
      ))}
      {onSave ? (
        <button
          type="button"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            try {
              await onSave(
                items.map((item, displayOrder) => {
                  const output = { ...item };
                  delete output.clientId;
                  return { ...output, displayOrder };
                })
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "Saving..." : "Save Quick Facts"}
        </button>
      ) : null}
    </section>
  );
}
