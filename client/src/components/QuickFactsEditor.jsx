import { useState } from "react";
import SortableHandle from "./SortableHandle.jsx";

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

  /* Splice, not swap.
     The old version exchanged the two positions, which is the same thing
     as a move only when they are adjacent -- fine for the arrow buttons it
     served, wrong for a drag that crosses several rows. */
  function moveTo(from, to) {
    if (from === to || to < 0) return;
    setItems((current) => {
      if (to >= current.length) return current;
      const next = [...current],
        [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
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
        <div
          className="repeat-row"
          key={item.clientId}
          data-sort-list="quick-facts"
          data-sort-id={item.clientId}
          data-index={index}
        >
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
            {/* The up/down arrows are replaced by the same reorder mechanic
                the rest of the editor uses: the row is the grab target, and
                the control behind it keeps the keyboard path (Space to
                lift, arrows to move, Escape to cancel) and the live
                announcements. No glyph, no arrow pair. */}
            <SortableHandle
              itemId={item.clientId}
              index={index}
              itemCount={items.length}
              label={item.label || `Fact ${index + 1}`}
              listId="quick-facts"
              surface
              onMove={moveTo}
            />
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
