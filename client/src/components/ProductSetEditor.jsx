import { useEffect, useRef, useState } from "react";
import { searchSetComponentSkus } from "../services/catalogApi.js";
import ProductThumbnail from "./ProductThumbnail.jsx";
import SortableHandle from "./SortableHandle.jsx";

export default function ProductSetEditor({
  productId,
  items,
  setItems,
  issues = [],
  readOnly = false,
}) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const sequence = useRef(0);
  const issue = issues.find((item) =>
    ["set", "setComponent"].includes(item.entity)
  );

  useEffect(() => {
    const query = search.trim();
    if (!query || readOnly) return undefined;
    const request = ++sequence.current;
    const timer = setTimeout(() => {
      void searchSetComponentSkus(productId, query).then(
        (response) => {
          if (request !== sequence.current) return;
          setResults(response.items);
          setError("");
          setLoading(false);
          setAnnouncement(`${response.items.length} eligible SKU results.`);
        },
        (requestError) => {
          if (request !== sequence.current) return;
          setResults([]);
          setError(requestError.message);
          setLoading(false);
        }
      );
    }, 200);
    return () => clearTimeout(timer);
  }, [productId, readOnly, search]);

  const selected = new Set(items.map((item) => item.sku));
  function move(index, target) {
    setItems((current) => {
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  return (
    <section
      className={`panel stack-form${issue ? " invalid-card" : ""}`}
      aria-labelledby="set-items-heading"
      data-error-key={
        issue
          ? `${issue.entity}:${issue.entityId || ""}:setComponents`
          : "set::setComponents"
      }
      tabIndex={issue ? -1 : undefined}
    >
      <h2 id="set-items-heading">Items in this Set</h2>
      <label>
        Search products by SKU...
        <input
          value={search}
          disabled={readOnly}
          maxLength="64"
          onChange={(event) => {
            const value = event.target.value;
            setSearch(value);
            setError("");
            setLoading(Boolean(value.trim()));
            if (!value.trim()) setResults([]);
          }}
          placeholder="Search products by SKU..."
        />
      </label>
      {loading ? <p role="status">Searching...</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {issue ? <p role="alert">{issue.message}</p> : null}
      <span className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </span>
      {results.length ? (
        <ul className="set-item-list" aria-label="Eligible Set item SKUs">
          {results.map((item) => (
            <li key={item.sku} className="set-item-row">
              <ProductThumbnail
                image={item.primaryImage}
                productName={item.productName}
              />
              <span>
                <strong>
                  {item.productName}
                  {item.variantId ? " / Variation" : ""}
                </strong>
                <small className="block-muted">SKU: {item.sku}</small>
                <small className="block-muted">
                  Available: {item.availableQuantity}
                </small>
              </span>
              <button
                type="button"
                aria-label={`Add ${item.sku} to this Set`}
                disabled={readOnly || selected.has(item.sku)}
                onClick={() => {
                  setItems((current) => [
                    ...current,
                    { ...item, requiredQuantity: 1 },
                  ]);
                  setAnnouncement(`Added SKU ${item.sku}.`);
                }}
              >
                <span aria-hidden="true">+</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="set-item-list" aria-label="Selected Set items">
        {items.map((item, index) => (
          <li
            key={item.sku}
            className="set-item-row"
            data-sort-list="set-components"
            data-sort-id={item.sku}
            data-index={index}
          >
            <SortableHandle
              itemId={item.sku}
              index={index}
              itemCount={items.length}
              label={`Set item ${item.sku}`}
              listId="set-components"
              onMove={move}
              disabled={readOnly}
            />
            <ProductThumbnail
              image={item.primaryImage}
              productName={item.productName}
            />
            <span>
              <strong>
                {item.productName}
                {item.variantId ? " / Variation" : ""}
              </strong>
              <small className="block-muted">SKU: {item.sku}</small>
              <small className="block-muted">
                Available: {item.availableQuantity}
              </small>
            </span>
            <label>
              Quantity
              <input
                type="number"
                min="1"
                step="1"
                value={item.requiredQuantity}
                disabled={readOnly}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry) =>
                      entry.sku === item.sku
                        ? {
                            ...entry,
                            requiredQuantity: Number(event.target.value),
                          }
                        : entry
                    )
                  )
                }
              />
            </label>
            {!readOnly ? (
              <button
                type="button"
                className="danger secondary"
                onClick={() => {
                  setItems((current) =>
                    current.filter((entry) => entry.sku !== item.sku)
                  );
                  setAnnouncement(`Removed SKU ${item.sku}.`);
                }}
              >
                Remove
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="block-muted">
        A Custom Set needs at least two distinct items before activation.
        Availability is derived from component stock.
      </p>
      {readOnly ? (
        <p className="block-muted">Return to Draft to edit Set items.</p>
      ) : null}
    </section>
  );
}
