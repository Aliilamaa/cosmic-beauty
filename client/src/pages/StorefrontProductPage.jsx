import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import ProductGallery from "../components/ProductGallery.jsx";
import DiscoveryCarousel from "../components/DiscoveryCarousel.jsx";
import PageTitle from "../components/PageTitle.jsx";
import StorefrontProductCard from "../components/StorefrontProductCard.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import { centsToDollars } from "../utils/money.js";
import {
  MAX_LINE_QUANTITY,
  remainingLabel,
  shouldShowRemaining,
} from "../utils/cartQuantity.js";
import { useCart } from "../context/CartContext.jsx";

function money(cents) {
  return Number.isSafeInteger(cents)
    ? `USD ${centsToDollars(cents)}`
    : "Price unavailable";
}

function priceRange(product) {
  const minimum = money(product.minimumPriceCents);
  return product.minimumPriceCents === product.maximumPriceCents
    ? minimum
    : `From ${minimum}`;
}

function validQuantity(value) {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

/** Never below one, never above the basket cap or the authoritative ceiling. */
function clampQuantity(value, ceiling) {
  const limit = Number.isInteger(ceiling)
    ? Math.min(MAX_LINE_QUANTITY, ceiling)
    : MAX_LINE_QUANTITY;
  return Math.max(1, Math.min(value, Math.max(1, limit)));
}

function customSetPrice(product, selected) {
  const groups = product.customSetGroups ?? [];
  if (
    product.setType !== "custom" ||
    !groups.length ||
    Object.keys(selected).length !== groups.length
  )
    return null;
  const total = groups.reduce((sum, group) => {
    const choice = group.choices.find(({ sku }) => sku === selected[group.id]);
    return choice
      ? sum + choice.effectivePriceCents * group.requiredQuantity
      : Number.NaN;
  }, 0);
  if (!Number.isSafeInteger(total)) return null;
  if (product.customSetPricing.mode === "manual")
    return product.customSetPricing.manualPriceCents;
  if (product.customSetPricing.mode === "discount")
    return Math.floor(
      (total * (10000 - product.customSetPricing.discountBasisPoints) + 5000) /
        10000
    );
  return total;
}

const componentName = (choice) => choice.productName ?? choice.displayName;

/* Component imagery resolves to the selected variant's own image, then the
   owning product's primary image, then the storefront placeholder. The
   server sends whichever of the first two exists as `primaryImage`. */
function ComponentImage({ choice, decorative = false }) {
  const name = componentName(choice);
  if (!choice.primaryImage)
    return (
      <span
        className="storefront-custom-set-thumbnail storefront-image-placeholder"
        {...(decorative
          ? { "aria-hidden": "true" }
          : { role: "img", "aria-label": `No image for ${name}` })}
      >
        COSMIC BEAUTY
      </span>
    );
  return (
    <img
      className="storefront-custom-set-thumbnail"
      src={storefrontApi.storefrontImageUrl(
        choice.primaryImage.id,
        "thumbnail",
        choice.primaryImage.version
      )}
      alt={decorative ? "" : choice.primaryImage.altText || name}
      width="64"
      height="72"
      loading="lazy"
    />
  );
}

/* Name, option and price in one column, shared by the included list and the
   choice rows so both read on the same grid. */
function ComponentCopy({ choice, requiredQuantity }) {
  return (
    <span className="storefront-custom-set-item-copy">
      <strong>{componentName(choice)}</strong>
      {choice.optionLabel ? (
        <span className="storefront-custom-set-item-option">
          {choice.optionLabel}
        </span>
      ) : null}
      <span className="storefront-custom-set-item-price">
        {money(choice.effectivePriceCents)}
        {requiredQuantity > 1 ? ` · ×${requiredQuantity}` : ""}
      </span>
      {choice.available ? null : (
        <span className="storefront-field-error">Currently unavailable</span>
      )}
    </span>
  );
}

function RelatedSection({ title, products, recommendations = false }) {
  if (!products.length) return null;
  if (recommendations && products.length > 4) {
    return (
      <DiscoveryCarousel
        items={products}
        getKey={(product) => product.slug}
        renderItem={(product) => <StorefrontProductCard product={product} />}
        heading={title}
        headingId="product-recommendations-heading"
        trackAriaLabel="You may also like products"
        sectionClassName="storefront-section storefront-related-products storefront-recommendations"
        trackClassName="storefront-carousel-track storefront-recommendations-track"
        prevLabel="Previous recommendations"
        nextLabel="Next recommendations"
        autoplay={false}
        loop={false}
      />
    );
  }
  return (
    <section
      className={`storefront-section storefront-related-products${recommendations ? " storefront-recommendations" : ""}`}
    >
      <div className="storefront-section-heading">
        <h2>{title}</h2>
      </div>
      <div className="storefront-product-grid">
        {products.map((product) => (
          <StorefrontProductCard key={product.slug} product={product} />
        ))}
      </div>
    </section>
  );
}

function ProductDescription({ description }) {
  const paragraphRef = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  const measure = useCallback(() => {
    const paragraph = paragraphRef.current;
    if (paragraph)
      setCanExpand(paragraph.scrollHeight > paragraph.clientHeight + 1);
  }, []);
  const setParagraphRef = useCallback(
    (node) => {
      paragraphRef.current = node;
      if (node) window.requestAnimationFrame(measure);
    },
    [measure]
  );
  useEffect(() => {
    if (expanded) return undefined;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [expanded, measure]);
  if (!description) return null;
  return (
    <div className="storefront-product-description-block">
      <h2>Description</h2>
      <p
        ref={setParagraphRef}
        id="product-description"
        className={expanded ? "is-expanded" : ""}
      >
        {description}
      </p>
      {canExpand || expanded ? (
        <button
          type="button"
          className="storefront-description-toggle"
          aria-expanded={expanded}
          aria-controls="product-description"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

export default function StorefrontProductPage() {
  const { addItem } = useCart();
  const { slug } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState({ key: null, data: null, error: null });
  const [retry, setRetry] = useState(0);
  const [selections, setSelections] = useState({});
  const [componentSelections, setComponentSelections] = useState({});
  const [quantity, setQuantity] = useState("1");
  const requestKey = `${slug}:${retry}`;
  const loading = state.key !== requestKey;

  useEffect(() => {
    let active = true;
    storefrontApi.getProduct(slug).then(
      (data) => {
        if (active) {
          setSelections({});
          setComponentSelections(
            Object.fromEntries(
              (data.product.customSetGroups ?? [])
                .filter(
                  (group) =>
                    group.choices.filter((choice) => choice.available)
                      .length === 1
                )
                .map((group) => [
                  group.id,
                  group.choices.find((choice) => choice.available).sku,
                ])
            )
          );
          setQuantity("1");
          setState({ key: requestKey, data, error: null });
        }
      },
      (error) => active && setState({ key: requestKey, data: null, error })
    );
    return () => {
      active = false;
    };
  }, [requestKey, slug]);

  const product = state.data?.product;
  const exactVariation = useMemo(() => {
    if (!product || product.sellableMode !== "configurable") return null;
    if (Object.keys(selections).length !== product.optionTypes.length)
      return null;
    return (
      product.variations.find((variation) =>
        product.optionTypes.every(
          (type) => variation.selections[type.id] === selections[type.id]
        )
      ) ?? null
    );
  }, [product, selections]);

  function valueAvailable(typeId, valueId) {
    const candidate = { ...selections, [typeId]: valueId };
    return product.variations.some(
      (variation) =>
        variation.available &&
        Object.entries(candidate).every(
          ([selectedTypeId, selectedValueId]) =>
            variation.selections[selectedTypeId] === selectedValueId
        )
    );
  }

  if (loading)
    return (
      <>
        <main
          id="main"
          className="storefront-state storefront-state-page"
          role="status"
        >
          <span className="storefront-state-mark" aria-hidden="true" />
          <h1>Loading product…</h1>
          <p>Preparing the product details.</p>
        </main>
      </>
    );
  if (state.error) {
    const notFound = state.error.status === 404;
    return (
      <>
        <PageTitle section={notFound ? "Product unavailable" : "Product"} />
        <main
          id="main"
          className="storefront-state storefront-state-page"
          role={notFound ? undefined : "alert"}
        >
          <span className="storefront-state-mark" aria-hidden="true" />
          <h1>
            {notFound ? "Product unavailable" : "We couldn’t load this product"}
          </h1>
          <p>
            {notFound
              ? "This product is not currently available."
              : state.error.message}
          </p>
          {notFound ? (
            <button
              type="button"
              className="storefront-secondary-action"
              onClick={() => navigate("/shop")}
            >
              Return to Shop
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setRetry((value) => value + 1)}
            >
              Try again
            </button>
          )}
        </main>
      </>
    );
  }

  const regularPrice = exactVariation?.regularPriceCents;
  const salePrice = exactVariation?.salePriceCents;
  /* A group offering a single allowed SKU leaves the customer no decision, so
     it is presented as an included item rather than a one-option question. */
  const customSetGroups = product.customSetGroups ?? [];
  /* Availability decides it, on exactly the terms the preselect effect above
     uses: a group whose only sellable SKU is already chosen for the customer
     must not be dressed up as a question. */
  const offered = (group) => group.choices.filter((choice) => choice.available);
  const includedComponents = customSetGroups
    .filter((group) => offered(group).length <= 1)
    .map((group) => ({ group, choice: offered(group)[0] ?? group.choices[0] }))
    .filter(({ choice }) => choice);
  const chooseGroups = customSetGroups.filter(
    (group) => offered(group).length > 1
  );
  const selectionComplete =
    (product.sellableMode !== "configurable" || Boolean(exactVariation)) &&
    (product.setType !== "custom" ||
      !product.customSetGroups?.length ||
      Object.keys(componentSelections).length ===
        product.customSetGroups.length);
  /* Whole-product sold out.

     `product.available` is the server's one authoritative availability
     boolean (derived from PUBLIC_AVAILABLE_QUANTITY_SQL, which already
     understands simple products, Ready Sets, Custom Sets and the sum across
     a configurable product's variants). For a configurable product it is
     false only when no variant is sellable, so this never overrides the
     per-variation logic below -- it only covers the case where there is
     nothing left to choose. `=== false` because the field is null when the
     figure is not an integer, and null must not read as sold out. */
  const soldOut = product.available === false;
  const available =
    !soldOut &&
    (product.sellableMode !== "configurable" ||
      exactVariation?.available === true);
  /**
   * The absolute quantity this page may offer for whatever is selected right
   * now, or null while the selection is still incomplete.
   *
   * One rule per sellable kind, each reading the inventory that actually owns
   * the units: a Configurable line is bounded by its chosen Variation and
   * never by the parent, and a Custom Set by the scarcest component it was
   * built from, after each group's requiredQuantity has been applied.
   */
  const quantityCeiling = (() => {
    if (product.sellableMode === "configurable")
      return exactVariation ? (exactVariation.maxQuantity ?? null) : null;
    if (product.setType === "custom") {
      if (!customSetGroups.length || !selectionComplete) return null;
      const chosen = customSetGroups.map((group) =>
        group.choices.find(
          (choice) => choice.sku === componentSelections[group.id]
        )
      );
      if (chosen.some((choice) => !Number.isInteger(choice?.maxQuantity)))
        return null;
      return Math.min(...chosen.map((choice) => choice.maxQuantity));
    }
    return Number.isInteger(product.maxQuantity) ? product.maxQuantity : null;
  })();
  /* A quantity the ceiling already refuses is never rendered: changing the
     selected Variation or component corrects what is on screen at once,
     rather than leaving an impossible figure for the Cart to pull back. */
  const displayQuantity =
    validQuantity(quantity) &&
    Number(quantity) !== clampQuantity(Number(quantity), quantityCeiling)
      ? String(clampQuantity(Number(quantity), quantityCeiling))
      : quantity;
  const liveQuantity = validQuantity(displayQuantity)
    ? Number(displayQuantity)
    : null;
  const atQuantityCeiling =
    liveQuantity !== null &&
    (liveQuantity >= MAX_LINE_QUANTITY ||
      (Number.isInteger(quantityCeiling) && liveQuantity >= quantityCeiling));
  const quantityRemaining =
    Number.isInteger(quantityCeiling) && liveQuantity !== null
      ? Math.max(0, quantityCeiling - liveQuantity)
      : null;
  const quantityError = validQuantity(displayQuantity)
    ? ""
    : "Enter a whole number of 1 or more.";
  const selectedCustomPrice = customSetPrice(product, componentSelections);
  function goBack() {
    if ((window.history.state?.idx ?? 0) > 0) navigate(-1);
    else navigate("/shop");
  }
  /* The ceiling is enforced in the handler, not only on the disabled
     attribute: a burst of clicks resolves against the newest quantity through
     the functional update, so it can reach the ceiling and never pass it. */
  function changeQuantity(change) {
    setQuantity((current) =>
      String(
        clampQuantity(
          (validQuantity(current) ? Number(current) : 1) + change,
          quantityCeiling
        )
      )
    );
  }
  function addToCart() {
    const selected =
      product.sellableMode === "configurable"
        ? Object.entries(exactVariation.selections).map(
            ([optionTypeId, optionValueId]) => ({ optionTypeId, optionValueId })
          )
        : [];
    addItem(
      {
        slug: product.slug,
        quantity: clampQuantity(Number(quantity), quantityCeiling),
        selections: selected,
        ...(product.setType === "custom"
          ? {
              componentSelections: Object.entries(componentSelections).map(
                ([groupId, sku]) => ({ groupId, sku })
              ),
            }
          : {}),
      },
      product.name,
      // The exact ceiling for the exact thing being added -- the selected
      // Variation or the chosen components, never the parent row -- so the
      // same most-restrictive-wins rule CartContext applies to a Shop card's
      // listing figure applies here too, for whichever configurable or
      // Custom Set selection this happens to be.
      { maxQuantity: quantityCeiling }
    );
  }
  return (
    <>
      <PageTitle section={product.name} />
      <main id="main">
        <div className="storefront-product-shell">
          <div className="storefront-product-detail">
            <div className="storefront-product-media-column">
              <button
                type="button"
                className="storefront-product-back"
                onClick={goBack}
                aria-label="Back to previous page"
              >
                <span aria-hidden="true">‹</span> Back
              </button>
              <ProductGallery
                key={`${product.slug}:${exactVariation ? Object.values(exactVariation.selections).join(":") : "default"}`}
                images={product.gallery}
                productName={product.name}
                selectedImageId={
                  exactVariation
                    ? (exactVariation.imageId ?? product.gallery[0]?.id)
                    : null
                }
              />
            </div>
            <section className="storefront-product-purchase">
              {product.brand ? (
                <Link
                  className="storefront-kicker"
                  to={`/shop?brand=${product.brand.slug}`}
                >
                  {product.brand.name}
                </Link>
              ) : null}
              <h1>{product.name}</h1>
              {soldOut ? (
                <p className="storefront-product-soldout" role="status">
                  SOLD OUT
                </p>
              ) : null}
              <div
                className="storefront-product-detail-price"
                aria-live="polite"
              >
                {selectedCustomPrice !== null ? (
                  <strong>{money(selectedCustomPrice)}</strong>
                ) : exactVariation ? (
                  salePrice !== null ? (
                    <>
                      <del>{money(regularPrice)}</del>
                      <strong>{money(salePrice)}</strong>
                    </>
                  ) : (
                    <strong>{money(regularPrice)}</strong>
                  )
                ) : (
                  /* priceRange already drops "From" when minimum and maximum
                     agree, which is the only honest reading for a set that
                     resolves to one fixed price however it is configured. */
                  <strong>{priceRange(product)}</strong>
                )}
              </div>
              <ProductDescription
                key={product.slug}
                description={product.description}
              />
              {product.optionTypes.map((type) => (
                <fieldset key={type.id} className="storefront-option-selector">
                  <legend>{type.name}</legend>
                  <div>
                    {type.values.map((value) => (
                      <button
                        key={value.id}
                        type="button"
                        aria-pressed={selections[type.id] === value.id}
                        disabled={!valueAvailable(type.id, value.id)}
                        onClick={() =>
                          setSelections((current) => ({
                            ...current,
                            [type.id]: value.id,
                          }))
                        }
                      >
                        {value.value}
                      </button>
                    ))}
                  </div>
                </fieldset>
              ))}
              {includedComponents.length ? (
                <section
                  className="storefront-custom-set-included"
                  aria-labelledby="custom-set-included-heading"
                >
                  <h3 id="custom-set-included-heading">Included in your set</h3>
                  <ul>
                    {includedComponents.map(({ group, choice }) => (
                      <li key={group.id} className="storefront-custom-set-item">
                        <ComponentImage choice={choice} />
                        <ComponentCopy
                          choice={choice}
                          requiredQuantity={group.requiredQuantity}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {chooseGroups.map((group) => (
                <fieldset
                  key={group.id}
                  className="storefront-option-selector storefront-custom-set-group"
                >
                  <legend>
                    {group.name}
                    {group.requiredQuantity > 1
                      ? ` (includes ×${group.requiredQuantity})`
                      : ""}
                  </legend>
                  <div>
                    {group.choices.map((choice) => (
                      <label
                        key={choice.sku}
                        className="storefront-custom-set-choice"
                      >
                        <input
                          type="radio"
                          name={`custom-set-${group.id}`}
                          value={choice.sku}
                          checked={componentSelections[group.id] === choice.sku}
                          disabled={!choice.available}
                          onChange={() =>
                            setComponentSelections((current) => ({
                              ...current,
                              [group.id]: choice.sku,
                            }))
                          }
                        />
                        <ComponentImage choice={choice} decorative />
                        <ComponentCopy
                          choice={choice}
                          requiredQuantity={group.requiredQuantity}
                        />
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
              {product.sellableMode === "configurable" ? (
                <p className="storefront-selection-status" aria-live="polite">
                  {!selectionComplete
                    ? "Choose one value for each option."
                    : available
                      ? "Selected variation is available."
                      : "Selected variation is unavailable."}
                </p>
              ) : null}
              {product.setType === "custom" ? (
                <p className="storefront-selection-status" aria-live="polite">
                  {selectionComplete
                    ? "Your Custom Set is complete."
                    : chooseGroups.some(
                          (group) => !componentSelections[group.id]
                        )
                      ? "Choose one item from every group."
                      : "An included item is currently unavailable."}
                </p>
              ) : null}
              {/* Quantity, the stock note and the priced action read as one
                  decision, so they share a block rather than floating apart. */}
              <div className="storefront-purchase-block">
                <div className="storefront-product-quantity-row">
                  <span>Quantity</span>
                  <div className="storefront-quantity-control">
                    <button
                      type="button"
                      aria-label="Decrease quantity"
                      disabled={liveQuantity !== null && liveQuantity <= 1}
                      onClick={() => changeQuantity(-1)}
                    >
                      −
                    </button>
                    <input
                      inputMode="numeric"
                      aria-label="Quantity"
                      value={displayQuantity}
                      aria-invalid={Boolean(quantityError)}
                      aria-describedby="product-quantity-error"
                      onChange={(event) => setQuantity(event.target.value)}
                    />
                    <button
                      type="button"
                      aria-label="Increase quantity"
                      disabled={atQuantityCeiling}
                      onClick={() => changeQuantity(1)}
                    >
                      +
                    </button>
                  </div>
                </div>
                {shouldShowRemaining(quantityRemaining) ? (
                  <p className="storefront-quantity-remaining" aria-live="polite">
                    <strong>{remainingLabel(quantityRemaining)}</strong>
                  </p>
                ) : null}
                <p id="product-quantity-error" className="storefront-field-error">
                  {quantityError}
                </p>
                <button
                  type="button"
                  className="storefront-primary-action"
                  disabled={
                    Boolean(quantityError) ||
                    !selectionComplete ||
                    !available ||
                    quantityCeiling === 0
                  }
                  onClick={addToCart}
                  aria-label={
                    soldOut
                      ? `${product.name} is sold out`
                      : `Add ${product.name} to cart`
                  }
                >
                  {/* No price inside the button: the price already has a home
                      in the header, and concatenating it here produced
                      "AddFrom USD 57.00" on an unresolved Custom Set. */}
                  <span>{soldOut ? "Sold out" : "ADD TO CART"}</span>
                </button>
              </div>
              {product.quickFacts.length ? (
                <dl className="storefront-quick-facts">
                  {product.quickFacts.map((fact) => (
                    <div key={`${fact.label}:${fact.value}`}>
                      <dt>{fact.label}</dt>
                      <dd>{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </section>
          </div>
        </div>

        {product.setType === "custom" && product.setComponents.length ? (
          <section className="storefront-section storefront-set-contents">
            <h2>ITEMS IN THIS SET</h2>
            <ol>
              {product.setComponents.map((item, index) => (
                <li key={`${item.displayName}:${index}`}>
                  {item.primaryImage ? (
                    <img
                      src={storefrontApi.storefrontImageUrl(
                        item.primaryImage.id,
                        "thumbnail",
                        item.primaryImage.version
                      )}
                      alt={item.primaryImage.altText || item.displayName}
                      width="96"
                      height="112"
                      loading="lazy"
                    />
                  ) : (
                    <span className="storefront-image-placeholder">
                      COSMIC BEAUTY
                    </span>
                  )}
                  <span>{item.displayName}</span>
                  <strong>×{item.requiredQuantity}</strong>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <section className="storefront-section storefront-product-content">
          {[
            ["Ingredients", product.ingredients],
            ["How to use", product.howToUse],
            ["Warnings", product.warnings],
          ]
            .filter(([, content]) => content)
            .map(([label, content]) => (
              <details key={label}>
                <summary>{label}</summary>
                <p>{content}</p>
              </details>
            ))}
        </section>
        <RelatedSection
          title="COMPLETE THE LOOK"
          products={state.data.completeLook}
        />
        <RelatedSection
          title="You may also like"
          products={state.data.similarProducts}
          recommendations
          key={state.data.product.slug}
        />
      </main>
    </>
  );
}
