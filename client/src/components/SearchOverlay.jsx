import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as storefrontApi from "../services/storefrontApi.js";
import { centsToDollars } from "../utils/money.js";

const SUGGESTION_LIMIT = 6;
const DEBOUNCE_MS = 220;

const money = (value) =>
  Number.isSafeInteger(value) ? `USD ${centsToDollars(value)}` : null;

/**
 * The shell's search: a disclosure anchored under the header that suggests
 * products as the customer types, and hands anything broader to Shop.
 *
 * It is not a second search system. Suggestions come from the same public
 * product endpoint Shop uses, so archived and non-public products are
 * filtered by the server exactly as they are everywhere else -- there is no
 * second visibility rule here to keep in step. Submitting still sets `q` and
 * lets Shop do the real work.
 *
 * The panel stays a disclosure rather than a dialog: the page behind remains
 * visible and scrollable, because a customer searching from a product page
 * has not left it.
 */
export default function SearchOverlay({ open, onClose, triggerRef, panelId }) {
  const [value, setValue] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [highlight, setHighlight] = useState(-1);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  // Latest-request guard: a slower response for an earlier keystroke must
  // never replace the results of a later one.
  const sequenceRef = useRef(0);
  const navigate = useNavigate();
  const listboxId = `${panelId}-suggestions`;

  const closeAndRestore = useCallback(() => {
    triggerRef?.current?.focus();
    onClose();
  }, [onClose, triggerRef]);

  // The query the field is actually asking about. Trimming happens here, at
  // the request boundary, and never against the text being typed -- the
  // visible value is only ever what the customer entered.
  const query = value.trim();
  // Derived, not stored: a query too short to ask about has no suggestions,
  // without an effect racing the keystroke to clear them.
  const visible = query.length < 2 ? [] : suggestions;

  useEffect(() => {
    // One character is not a query worth asking the server about.
    if (!open || query.length < 2) return undefined;
    const request = ++sequenceRef.current;
    const timer = window.setTimeout(() => {
      storefrontApi
        .getProducts({ q: query, page: 1, limit: SUGGESTION_LIMIT })
        .then(
          (result) => {
            if (request !== sequenceRef.current) return;
            setSuggestions((result?.products ?? []).slice(0, SUGGESTION_LIMIT));
            setHighlight(-1);
          },
          () => {
            // A failed lookup is not a failed search: the field and its
            // submit path keep working, silently, with nothing suggested.
            if (request === sequenceRef.current) setSuggestions([]);
          }
        );
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      // Whatever was in flight for this query is now answering a question
      // nobody is asking any more.
      sequenceRef.current += 1;
    };
  }, [open, query]);

  // Nothing is carried between openings. Adjusted during render rather than
  // in an effect: closing the panel is a new question, not a side effect.
  const [lastOpen, setLastOpen] = useState(open);
  if (lastOpen !== open) {
    setLastOpen(open);
    setValue("");
    setSuggestions([]);
    setHighlight(-1);
  }

  // Dismissing the suggestion list, without losing the query behind it.
  const dismissSuggestions = useCallback(() => {
    sequenceRef.current += 1;
    setSuggestions([]);
    setHighlight(-1);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const trigger = triggerRef?.current;
    inputRef.current?.focus();
    const onPointerDown = (event) => {
      if (trigger?.contains(event.target)) return;
      if (!panelRef.current?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [onClose, open, triggerRef]);

  // Escape lives on the document so it works from anywhere in the panel, not
  // only while the field holds focus. It reads the suggestion count as a
  // dependency rather than through a ref: two listener swaps are cheaper than
  // a value read during render.
  const hasSuggestions = visible.length > 0;
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      // First it dismisses the suggestions, then it closes the panel: a
      // customer who opened the list by accident keeps what they typed.
      if (hasSuggestions) dismissSuggestions();
      else closeAndRestore();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeAndRestore, dismissSuggestions, hasSuggestions, open]);

  const openProduct = useCallback(
    (slug) => {
      navigate(`/products/${slug}`);
      onClose();
    },
    [navigate, onClose]
  );

  const announcement = useMemo(() => {
    if (query.length < 2) return "";
    return visible.length
      ? `${visible.length} product ${visible.length === 1 ? "suggestion" : "suggestions"}`
      : "No product suggestions";
  }, [query, visible.length]);

  if (!open) return null;

  function submit(event) {
    event.preventDefault();
    // Shop owns the query contract; the shell only sets `q`.
    navigate(query ? `/shop?q=${encodeURIComponent(query)}` : "/shop");
    onClose();
  }

  function onKeyDown(event) {
    if (!visible.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight((current) => (current + 1) % visible.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight((current) =>
        current <= 0 ? visible.length - 1 : current - 1
      );
    } else if (event.key === "Enter" && highlight >= 0) {
      // A highlighted product wins over the broader Shop search.
      event.preventDefault();
      openProduct(visible[highlight].slug);
    }
  }

  return (
    <div
      ref={panelRef}
      id={panelId}
      className="storefront-search-panel"
      role="search"
      aria-label="Search products"
    >
      <form className="storefront-search-form" onSubmit={submit}>
        <label className="storefront-search-field">
          <span className="storefront-sr-only">Search products</span>
          <input
            ref={inputRef}
            type="search"
            name="q"
            maxLength="100"
            autoComplete="off"
            role="combobox"
            aria-expanded={visible.length > 0}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              highlight >= 0 ? `${listboxId}-${highlight}` : undefined
            }
            placeholder="Search products, brands or categories"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </label>
        <button type="submit">Search</button>
        <button
          type="button"
          className="storefront-search-close"
          aria-label="Close search"
          onClick={closeAndRestore}
        >
          <span aria-hidden="true">×</span>
        </button>
      </form>

      <ul
        className="storefront-search-suggestions"
        id={listboxId}
        role="listbox"
        aria-label="Product suggestions"
        hidden={!visible.length}
      >
        {visible.map((product, index) => (
          <li
            key={product.slug}
            id={`${listboxId}-${index}`}
            role="option"
            aria-selected={index === highlight}
            className={index === highlight ? "is-highlighted" : ""}
          >
            {/* A suggestion is one exact product, so it opens that product --
                not a Shop page filtered down to a single result. */}
            <Link
              to={`/products/${product.slug}`}
              onClick={onClose}
              onMouseEnter={() => setHighlight(index)}
              tabIndex={-1}
            >
              <span className="storefront-search-thumb">
                {product.primaryImage ? (
                  <img
                    src={storefrontApi.storefrontImageUrl(
                      product.primaryImage.id,
                      "thumbnail",
                      product.primaryImage.version
                    )}
                    alt=""
                    loading="lazy"
                  />
                ) : (
                  <span
                    className="storefront-image-placeholder"
                    aria-hidden="true"
                  >
                    CB
                  </span>
                )}
              </span>
              <span className="storefront-search-copy">
                <strong>{product.name}</strong>
                {product.brand?.name ? (
                  <small>{product.brand.name}</small>
                ) : null}
              </span>
              {money(product.minimumPriceCents) ? (
                <span className="storefront-search-price">
                  {money(product.minimumPriceCents)}
                </span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>

      {/* Settled counts only: the debounce means this never fires per
          keystroke. */}
      <span className="storefront-sr-only" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
