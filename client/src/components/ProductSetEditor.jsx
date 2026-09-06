import { useEffect, useId, useMemo, useRef, useState } from "react";
import { searchSetComponentSkus } from "../services/catalogApi.js";
import CurrencyInput from "./CurrencyInput.jsx";
import ProductThumbnail from "./ProductThumbnail.jsx";
import SortableHandle from "./SortableHandle.jsx";

const MAX_RESULTS = 8,
  MAX_CHOICES = 20;

const money = (cents) =>
  Number.isSafeInteger(cents)
    ? `USD ${(cents / 100).toFixed(2)}`
    : "Unavailable";

const variantLabel = (choice) =>
  (choice.options ?? choice.optionValues ?? [])
    .map((option) => option.value)
    .join(" / ");

function priceSummary(choices) {
  const prices = choices
    .map((choice) => choice.effectivePriceCents)
    .filter(Number.isSafeInteger);
  if (!prices.length) return "";
  const min = Math.min(...prices),
    max = Math.max(...prices);
  return min === max ? money(min) : `From ${money(min)}`;
}

function rangeFor(groups, pricing) {
  if (groups.length < 2 || groups.some((group) => !group.choices.length))
    return null;
  const min = groups.reduce(
    (sum, group) =>
      sum +
      Math.min(...group.choices.map((choice) => choice.effectivePriceCents)) *
        group.requiredQuantity,
    0
  );
  const max = groups.reduce(
    (sum, group) =>
      sum +
      Math.max(...group.choices.map((choice) => choice.effectivePriceCents)) *
        group.requiredQuantity,
    0
  );
  const price = (value) =>
    pricing.mode === "manual"
      ? pricing.manualPriceCents
      : pricing.mode === "discount"
        ? Math.floor(
            (value * (10000 - pricing.discountBasisPoints) + 5000) / 10000
          )
        : value;
  return {
    componentMin: min,
    componentMax: max,
    effectiveMin: price(min),
    effectiveMax: price(max),
  };
}

/* One card describes one product, so the merchant never has to reason about
   the component groups and choice rows the server actually stores. */
function describe(group) {
  const catalog = group.catalog ?? group.choices,
    first = catalog[0] ?? group.choices[0] ?? null;
  return {
    catalog,
    productId: group.productId ?? first?.productId ?? null,
    productName: group.productName ?? first?.productName ?? group.name,
    brandName: group.brandName ?? first?.brandName ?? "",
    primaryImage: group.primaryImage ?? first?.primaryImage ?? null,
    configurable:
      catalog.some((choice) => choice.variantId) || catalog.length > 1,
  };
}

function revealTo(node) {
  node?.scrollIntoView?.({
    block: "nearest",
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
  });
}

export default function ProductSetEditor({
  productId,
  items: groups,
  setItems: setGroups,
  pricing = {
    mode: "automatic",
    discountBasisPoints: null,
    manualPriceCents: null,
  },
  setPricing,
  issues = [],
  readOnly = false,
}) {
  const [search, setSearch] = useState(""),
    [results, setResults] = useState([]),
    [open, setOpen] = useState(false),
    [activeIndex, setActiveIndex] = useState(0),
    [error, setError] = useState(""),
    [exactMatchSku, setExactMatchSku] = useState(null),
    [loadingCatalogId, setLoadingCatalogId] = useState(null),
    [announcement, setAnnouncement] = useState(""),
    [focusRequest, setFocusRequest] = useState(null),
    searchRef = useRef(null),
    cardRefs = useRef(new Map()),
    variantRefs = useRef(new Map()),
    sequence = useRef(0),
    fieldId = useId(),
    listboxId = `${fieldId}-results`,
    range = useMemo(() => rangeFor(groups, pricing), [groups, pricing]);

  /* Groups arriving from the server carry only the SKUs a merchant already
     allowed. Seeding those as the card's variant list keeps a box that is
     unchecked visible, so the same variant can be checked again. */
  useEffect(() => {
    setGroups((current) =>
      current.some((group) => !group.catalog)
        ? current.map((group) =>
            group.catalog ? group : { ...group, catalog: group.choices }
          )
        : current
    );
  }, [groups, setGroups]);

  useEffect(() => {
    const query = search.trim();
    if (!query || readOnly) return undefined;
    const request = ++sequence.current;
    const timer = setTimeout(
      () =>
        searchSetComponentSkus(productId, query).then(
          (response) => {
            if (request !== sequence.current) return;
            setResults(
              response.items
                .map((item) =>
                  item.choices
                    ? item
                    : {
                        productId: item.productId,
                        productName: item.productName,
                        brandName: item.brandName,
                        primaryImage: item.primaryImage,
                        choices: [item],
                      }
                )
                .slice(0, MAX_RESULTS)
            );
            setExactMatchSku(response.exactMatchSku ?? null);
            setActiveIndex(0);
            setOpen(true);
          },
          (requestError) => {
            if (request !== sequence.current) return;
            setError(requestError.message);
            setOpen(false);
          }
        ),
      200
    );
    return () => clearTimeout(timer);
  }, [productId, readOnly, search]);

  useEffect(() => {
    if (!focusRequest) return;
    const target =
      variantRefs.current.get(`${focusRequest.groupId}:${focusRequest.sku}`) ??
      cardRefs.current.get(focusRequest.groupId);
    if (!target) return;
    target.focus();
    revealTo(target);
    setFocusRequest(null);
  }, [focusRequest, groups]);

  const updateGroup = (id, patch) =>
    setGroups((current) =>
      current.map((group) => (group.id === id ? { ...group, ...patch } : group))
    );

  function addProduct(product) {
    const catalog = product.choices,
      decorate = (choice) => ({
        ...choice,
        productId: choice.productId ?? product.productId,
        productName: product.productName,
        primaryImage: choice.primaryImage ?? product.primaryImage ?? null,
      }),
      chosen =
        catalog.length === 1
          ? catalog.map(decorate)
          : catalog
              .filter((choice) => choice.sku === exactMatchSku)
              .map(decorate),
      id = crypto.randomUUID(),
      /* Sets saved before component groups existed keep their fixed-item
         payload shape until the merchant changes what a card allows. */
      legacy = groups.length > 0 && groups.every((group) => group.legacyFixed);
    setGroups((current) => [
      ...current,
      {
        id,
        name: (legacy
          ? `Included item ${current.length + 1}`
          : `Choose your ${product.productName}`
        ).slice(0, 160),
        requiredQuantity: 1,
        ...(legacy ? { legacyFixed: true } : {}),
        productId: product.productId,
        productName: product.productName,
        brandName: product.brandName ?? "",
        primaryImage: product.primaryImage ?? null,
        catalog,
        catalogLoaded: true,
        choices: chosen,
      },
    ]);
    setSearch("");
    setResults([]);
    setOpen(false);
    setAnnouncement(
      `Added ${product.productName} as Choice ${groups.length + 1}.${
        chosen.length ? "" : " Select the variants customers may choose."
      }`
    );
    setFocusRequest({ groupId: id, sku: chosen[0]?.sku ?? catalog[0]?.sku });
  }

  function toggleVariant(group, choice, checked) {
    const next = checked
      ? [
          ...group.choices,
          { ...choice, productName: describe(group).productName },
        ]
      : group.choices.filter((item) => item.sku !== choice.sku);
    updateGroup(group.id, {
      choices: next,
      ...(next.length === 1 ? {} : { legacyFixed: false }),
    });
  }

  function loadVariants(group) {
    const { productId: componentProductId, productName } = describe(group);
    setLoadingCatalogId(group.id);
    setError("");
    searchSetComponentSkus(productId, productName).then(
      (response) => {
        setLoadingCatalogId(null);
        const match = response.items
          .map((item) => (item.choices ? item : { ...item, choices: [item] }))
          .find(
            (item) =>
              (componentProductId && item.productId === componentProductId) ||
              item.productName === productName
          );
        updateGroup(group.id, {
          catalogLoaded: true,
          ...(match
            ? {
                catalog: [
                  ...match.choices,
                  ...group.choices.filter(
                    (choice) =>
                      !match.choices.some((item) => item.sku === choice.sku)
                  ),
                ],
              }
            : {}),
        });
      },
      (requestError) => {
        setLoadingCatalogId(null);
        setError(requestError.message);
      }
    );
  }

  function removeGroup(group, index) {
    setGroups((current) => current.filter((item) => item.id !== group.id));
    setAnnouncement(
      `Removed Choice ${index + 1}, ${describe(group).productName}.`
    );
    searchRef.current?.focus();
  }

  function searchKeyDown(event) {
    if (!open || !results.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(
        (current) => (current - 1 + results.length) % results.length
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      const product = results[activeIndex];
      if (product) addProduct(product);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  }

  const issue = issues.find((item) =>
      ["set", "setComponent"].includes(item.entity)
    ),
    full = groups.length >= MAX_CHOICES;

  return (
    <section className={`panel stack-form${issue ? " invalid-card" : ""}`}>
      <div className="section-heading">
        <h2>Items in this Set</h2>
      </div>
      <p className="block-muted">
        Add every product this Set includes. Customers pick one option from each
        Choice. A Custom Set has no SKU or stock of its own — the products added
        here carry both.
      </p>
      {issue ? <p role="alert">{issue.message}</p> : null}
      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
      <ol className="set-choice-list">
        {groups.map((group, index) => {
          const {
            catalog,
            productName,
            brandName,
            primaryImage,
            configurable,
          } = describe(group);
          return (
            <li
              key={group.id}
              className="set-choice-card"
              data-sort-list="custom-set-choices"
              data-sort-id={group.id}
              data-index={index}
            >
              <div className="set-choice-header">
                {!readOnly ? (
                  <SortableHandle
                    itemId={group.id}
                    index={index}
                    itemCount={groups.length}
                    label={`Choice ${index + 1}, ${productName}`}
                    listId="custom-set-choices"
                    surface
                    onMove={(from, to) =>
                      setGroups((current) => {
                        const next = [...current],
                          [moved] = next.splice(from, 1);
                        next.splice(to, 0, moved);
                        return next;
                      })
                    }
                  />
                ) : null}
                <ProductThumbnail
                  image={primaryImage}
                  productName={productName}
                  size="header"
                />
                <div className="set-choice-identity">
                  <p className="set-choice-index">Choice {index + 1}</p>
                  <h3
                    tabIndex={-1}
                    ref={(node) => {
                      if (node) cardRefs.current.set(group.id, node);
                      else cardRefs.current.delete(group.id);
                    }}
                  >
                    {productName}
                  </h3>
                  <p className="set-choice-meta">
                    {[brandName, priceSummary(group.choices)]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                {!readOnly ? (
                  <button
                    type="button"
                    className="secondary danger set-choice-remove"
                    aria-label={`Remove Choice ${index + 1}: ${productName}`}
                    onClick={() => removeGroup(group, index)}
                  >
                    Remove Choice
                  </button>
                ) : null}
              </div>
              {configurable ? (
                <fieldset className="set-variant-picker">
                  <legend>Variants customers may choose</legend>
                  {catalog.map((choice) => {
                    const selected = group.choices.some(
                      (item) => item.sku === choice.sku
                    );
                    return (
                      <label key={choice.sku} className="set-variant-option">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={selected}
                          ref={(node) => {
                            const key = `${group.id}:${choice.sku}`;
                            if (node) variantRefs.current.set(key, node);
                            else variantRefs.current.delete(key);
                          }}
                          onChange={(event) =>
                            toggleVariant(group, choice, event.target.checked)
                          }
                        />
                        <span className="set-variant-name">
                          {variantLabel(choice) || choice.sku}
                        </span>
                        <span className="set-variant-price">
                          {money(choice.effectivePriceCents)}
                        </span>
                        <small className="set-variant-sku block-muted">
                          SKU {choice.sku}
                          {Number.isFinite(choice.availableQuantity)
                            ? ` · ${choice.availableQuantity} available`
                            : ""}
                        </small>
                      </label>
                    );
                  })}
                  {!readOnly && !group.catalogLoaded ? (
                    <button
                      type="button"
                      className="secondary set-variant-load"
                      aria-label={`Show all variants of ${productName}`}
                      disabled={loadingCatalogId === group.id}
                      onClick={() => loadVariants(group)}
                    >
                      {loadingCatalogId === group.id
                        ? "Loading variants…"
                        : "Show all variants"}
                    </button>
                  ) : null}
                  {group.choices.length === 0 ? (
                    <p className="field-error set-variant-empty">
                      Select at least one variant customers may choose.
                    </p>
                  ) : null}
                </fieldset>
              ) : null}
              <div className="set-choice-footer">
                <label className="set-choice-quantity">
                  Quantity in set
                  <input
                    type="number"
                    min="1"
                    max="99"
                    disabled={readOnly}
                    value={group.requiredQuantity}
                    onChange={(event) =>
                      updateGroup(group.id, {
                        requiredQuantity: Number(event.target.value),
                      })
                    }
                  />
                </label>
                {!readOnly ? (
                  <details className="set-choice-label-editor">
                    <summary>Edit customer label</summary>
                    <label>
                      Customer label
                      <input
                        maxLength="160"
                        value={group.name}
                        onChange={(event) =>
                          updateGroup(group.id, { name: event.target.value })
                        }
                      />
                    </label>
                    <p className="block-muted">
                      Shown above this Choice on the product page.
                    </p>
                  </details>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {!readOnly ? (
        <div className="set-choice-search">
          <h3 className="set-choice-search-heading">
            {groups.length ? "Add another product" : "Add the first product"}
          </h3>
          <label htmlFor={fieldId}>Search product or SKU</label>
          <input
            id={fieldId}
            ref={searchRef}
            type="text"
            role="combobox"
            autoComplete="off"
            maxLength="160"
            disabled={full}
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              open && results[activeIndex]
                ? `${listboxId}-option-${activeIndex}`
                : undefined
            }
            placeholder="Search product or SKU"
            value={search}
            onKeyDown={searchKeyDown}
            onChange={(event) => {
              setSearch(event.target.value);
              setError("");
              /* An emptied field abandons its in-flight request and closes the
                 list, rather than leaving the previous query's results open. */
              if (!event.target.value.trim()) {
                sequence.current += 1;
                setResults([]);
                setExactMatchSku(null);
                setOpen(false);
              }
            }}
          />
          <p className="block-muted set-choice-search-hint">
            {full
              ? `A Custom Set may include up to ${MAX_CHOICES} Choices.`
              : "Search by product name or SKU, then pick a product to add it as the next Choice."}
          </p>
          {error ? <p role="alert">{error}</p> : null}
          <ul
            className="set-search-results"
            id={listboxId}
            role="listbox"
            aria-label="Product search results"
            hidden={!open || !results.length}
          >
            {results.map((product, index) => {
              const exact = product.choices.some(
                (choice) => choice.sku === exactMatchSku
              );
              return (
                <li
                  key={product.productId ?? product.choices[0]?.sku ?? index}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  className={`set-search-result${index === activeIndex ? " is-active" : ""}`}
                  aria-selected={index === activeIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => addProduct(product)}
                >
                  <ProductThumbnail
                    image={product.primaryImage}
                    productName={product.productName}
                  />
                  <span className="set-search-result-identity">
                    <strong>{product.productName}</strong>
                    <small className="block-muted">
                      {[
                        product.brandName,
                        product.choices.length > 1
                          ? `${product.choices.length} variants`
                          : `SKU ${product.choices[0]?.sku ?? ""}`,
                        exact ? `matches SKU ${exactMatchSku}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  <span className="set-search-result-price">
                    {priceSummary(product.choices)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <fieldset>
        <legend>Customer price</legend>
        <label>
          Pricing mode
          <select
            disabled={readOnly}
            value={pricing.mode}
            onChange={(event) =>
              setPricing({
                mode: event.target.value,
                discountBasisPoints:
                  event.target.value === "discount" ? 1000 : null,
                manualPriceCents:
                  event.target.value === "manual"
                    ? (range?.componentMin ?? null)
                    : null,
              })
            }
          >
            <option value="automatic">Automatic component total</option>
            <option value="discount">Component total with discount</option>
            <option value="manual">Manual fixed price</option>
          </select>
        </label>
        {pricing.mode === "discount" ? (
          <label>
            Discount percent
            <input
              type="number"
              min="0.01"
              max="99.99"
              step="0.01"
              disabled={readOnly}
              value={pricing.discountBasisPoints / 100}
              onChange={(event) =>
                setPricing({
                  ...pricing,
                  discountBasisPoints: Math.round(
                    Number(event.target.value) * 100
                  ),
                })
              }
            />
          </label>
        ) : null}
        {pricing.mode === "manual" ? (
          <CurrencyInput
            label="Manual customer price (USD)"
            value={pricing.manualPriceCents}
            onChange={(manualPriceCents) =>
              setPricing({ ...pricing, manualPriceCents })
            }
          />
        ) : null}
        {range ? (
          <dl>
            <dt>Automatic calculated range</dt>
            <dd>
              {range.componentMin === range.componentMax
                ? money(range.componentMin)
                : `${money(range.componentMin)} – ${money(range.componentMax)}`}
            </dd>
            <dt>Effective customer price</dt>
            <dd>
              {range.effectiveMin === range.effectiveMax
                ? money(range.effectiveMin)
                : `${money(range.effectiveMin)} – ${money(range.effectiveMax)}`}
            </dd>
          </dl>
        ) : (
          <p className="block-muted">
            Give every Choice at least one selected product to calculate the
            range.
          </p>
        )}
      </fieldset>
      {readOnly ? (
        <p className="block-muted">Return to Draft to edit this Custom Set.</p>
      ) : null}
    </section>
  );
}
