import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import ProductGallery from "../components/ProductGallery.jsx";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import StorefrontProductCard from "../components/StorefrontProductCard.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import { centsToDollars } from "../utils/money.js";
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
    : `${minimum} – ${money(product.maximumPriceCents)}`;
}

function validQuantity(value) {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

function RelatedSection({ title, products }) {
  if (!products.length) return null;
  return (
    <section className="storefront-section storefront-related-products">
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
  const [quantity, setQuantity] = useState("1");
  const requestKey = `${slug}:${retry}`;
  const loading = state.key !== requestKey;

  useEffect(() => {
    let active = true;
    storefrontApi.getProduct(slug).then(
      (data) => {
        if (active) {
          setSelections({});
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

  const navigation = state.data?.navigation ?? { categories: [], brands: [] };
  if (loading)
    return (
      <div className="storefront-page">
        <StorefrontHeader categories={[]} brands={[]} />
        <main className="storefront-state storefront-state-page" role="status">
          <span className="storefront-state-mark" aria-hidden="true" />
          <h1>Loading product…</h1>
          <p>Preparing the product details.</p>
        </main>
        <StorefrontFooter />
      </div>
    );
  if (state.error) {
    const notFound = state.error.status === 404;
    return (
      <div className="storefront-page">
        <StorefrontHeader categories={[]} brands={[]} />
        <main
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
            <Link to="/shop">Return to Shop</Link>
          ) : (
            <button
              type="button"
              onClick={() => setRetry((value) => value + 1)}
            >
              Try again
            </button>
          )}
        </main>
        <StorefrontFooter />
      </div>
    );
  }

  const regularPrice = exactVariation?.regularPriceCents;
  const salePrice = exactVariation?.salePriceCents;
  const selectionComplete =
    product.sellableMode !== "configurable" || Boolean(exactVariation);
  const available =
    product.sellableMode !== "configurable" ||
    exactVariation?.available === true;
  const quantityError = validQuantity(quantity)
    ? ""
    : "Enter a whole number of 1 or more.";
  const effectivePrice = exactVariation
    ? money(exactVariation.salePriceCents ?? exactVariation.regularPriceCents)
    : priceRange(product);
  function goBack() {
    if ((window.history.state?.idx ?? 0) > 0) navigate(-1);
    else navigate("/shop");
  }
  function changeQuantity(change) {
    const current = validQuantity(quantity) ? Number(quantity) : 1;
    setQuantity(String(Math.max(1, current + change)));
  }
  function addToCart() {
    const selected =
      product.sellableMode === "configurable"
        ? Object.entries(exactVariation.selections).map(
            ([optionTypeId, optionValueId]) => ({ optionTypeId, optionValueId })
          )
        : [];
    addItem(
      { slug: product.slug, quantity: Number(quantity), selections: selected },
      product.name
    );
  }
  return (
    <div className="storefront-page">
      <StorefrontHeader
        categories={navigation.categories}
        brands={navigation.brands}
        instagramUrl={state.data.storeDetails?.instagramUrl}
      />
      <main>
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
              <div
                className="storefront-product-detail-price"
                aria-live="polite"
              >
                {exactVariation ? (
                  salePrice !== null ? (
                    <>
                      <del>{money(regularPrice)}</del>
                      <strong>{money(salePrice)}</strong>
                    </>
                  ) : (
                    <strong>{money(regularPrice)}</strong>
                  )
                ) : (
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
              {product.sellableMode === "configurable" ? (
                <p className="storefront-selection-status" aria-live="polite">
                  {!selectionComplete
                    ? "Choose one value for each option."
                    : available
                      ? "Selected variation is available."
                      : "Selected variation is unavailable."}
                </p>
              ) : null}
              <div className="storefront-product-quantity-row">
                <span>Quantity</span>
                <div className="storefront-quantity-control">
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={validQuantity(quantity) && Number(quantity) <= 1}
                    onClick={() => changeQuantity(-1)}
                  >
                    −
                  </button>
                  <input
                    inputMode="numeric"
                    aria-label="Quantity"
                    value={quantity}
                    aria-invalid={Boolean(quantityError)}
                    aria-describedby="product-quantity-error"
                    onChange={(event) => setQuantity(event.target.value)}
                  />
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    onClick={() => changeQuantity(1)}
                  >
                    +
                  </button>
                </div>
              </div>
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
                  Number(quantity) > 99
                }
                onClick={addToCart}
                aria-label={`Add ${product.name} to cart`}
              >
                <span>Add</span> <span>{effectivePrice}</span>
              </button>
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
        />
      </main>
      <StorefrontFooter
        storeDetails={state.data.storeDetails}
        publishedPolicySlugs={state.data.publishedPolicySlugs}
      />
    </div>
  );
}
