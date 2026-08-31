import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as storefrontApi from "../services/storefrontApi.js";

const EMPTY_CART = {
  items: [],
  itemCount: 0,
  addItem: () => false,
  updateQuantity: () => {},
  removeItem: () => {},
  removePurchasedItems: () => {},
  identity: (item) => `${item.slug}:`,
  announcement: "",
  validation: { data: null, error: null, loading: false },
  retryValidation: () => {},
  reconcileValidatedCart: () => {},
};
const CartContext = createContext(EMPTY_CART);
const STORAGE_KEY = "cosmicBeauty.guestCart.v1";
const MAX_LINES = 50;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function canonical(item) {
  if (
    !item ||
    typeof item.slug !== "string" ||
    !SLUG_PATTERN.test(item.slug) ||
    !Number.isInteger(item.quantity) ||
    item.quantity < 1 ||
    item.quantity > 99
  )
    return null;
  if (item.selections !== undefined && !Array.isArray(item.selections))
    return null;
  const selections = item.selections ?? [];
  if (
    selections.length > 5 ||
    selections.some(
      (value) =>
        !value ||
        typeof value.optionTypeId !== "string" ||
        typeof value.optionValueId !== "string" ||
        !UUID_PATTERN.test(value.optionTypeId) ||
        !UUID_PATTERN.test(value.optionValueId)
    )
  )
    return null;
  const optionTypes = new Set(
    selections.map(({ optionTypeId }) => optionTypeId.toLowerCase())
  );
  if (optionTypes.size !== selections.length) return null;
  return {
    slug: item.slug,
    quantity: item.quantity,
    selections: selections
      .map(({ optionTypeId, optionValueId }) => ({
        optionTypeId: optionTypeId.toLowerCase(),
        optionValueId: optionValueId.toLowerCase(),
      }))
      .sort((a, b) => a.optionTypeId.localeCompare(b.optionTypeId)),
  };
}

function identity(item) {
  return `${item.slug}:${item.selections.map((value) => `${value.optionTypeId}=${value.optionValueId}`).join(",")}`;
}

function restore() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) throw new Error();
    const merged = new Map();
    for (const raw of parsed) {
      const item = canonical(raw);
      if (!item) continue;
      const key = identity(item);
      if (merged.has(key))
        merged.get(key).quantity = Math.min(
          99,
          merged.get(key).quantity + item.quantity
        );
      else if (merged.size < MAX_LINES) merged.set(key, item);
    }
    return [...merged.values()];
  } catch {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* memory fallback */
    }
    return [];
  }
}

function persist(items) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* memory fallback */
  }
}

function reconcile(items, validation) {
  return items.map((item, index) => {
    const row = validation?.items?.find((value) => value.index === index);
    return row?.status === "valid" &&
      Number.isInteger(row.effectiveQuantity) &&
      row.effectiveQuantity >= 1 &&
      row.effectiveQuantity <= 99
      ? { ...item, quantity: row.effectiveQuantity }
      : item;
  });
}

export function CartProvider({ children }) {
  const [items, setItems] = useState(restore);
  const [announcement, setAnnouncement] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const skipValidationRef = useRef(false);
  const [validation, setValidation] = useState({
    data: null,
    error: null,
    loading: items.length > 0,
  });
  useEffect(() => {
    if (skipValidationRef.current) {
      skipValidationRef.current = false;
      return undefined;
    }
    let active = true;
    if (!items.length) {
      persist([]);
      const emptyTimer = window.setTimeout(() => {
        if (active) setValidation({ data: null, error: null, loading: false });
      }, 0);
      return () => {
        active = false;
        window.clearTimeout(emptyTimer);
      };
    }
    const loadingTimer = window.setTimeout(() => {
      if (active) setValidation({ data: null, error: null, loading: true });
    }, 0);
    const timer = window.setTimeout(() => {
      storefrontApi.validateCart(items).then(
        (data) => {
          if (!active) return;
          const next = reconcile(items, data);
          persist(next);
          setValidation({ data, error: null, loading: false });
          if (data.items?.some((item) => item.quantityAdjusted))
            setAnnouncement("Quantity adjusted to the available maximum.");
          if (
            next.some((item, index) => item.quantity !== items[index].quantity)
          ) {
            skipValidationRef.current = true;
            setItems(next);
          }
        },
        (error) => {
          if (active) setValidation({ data: null, error, loading: false });
        }
      );
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(loadingTimer);
      window.clearTimeout(timer);
    };
  }, [items, retryCount]);
  useEffect(() => {
    const sync = (event) => {
      if (event.key === STORAGE_KEY) setItems(restore());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const addItem = useCallback(
    (candidate, name = "Item") => {
      const item = canonical(candidate);
      if (!item) return false;
      const key = identity(item);
      if (
        items.length >= MAX_LINES &&
        !items.some((value) => identity(value) === key)
      ) {
        setAnnouncement("Cart may contain at most 50 items.");
        return false;
      }
      setItems((current) => {
        const index = current.findIndex((value) => identity(value) === key);
        if (index >= 0) {
          const quantity = Math.min(
            99,
            current[index].quantity + item.quantity
          );
          const next = [...current];
          next[index] = { ...current[index], quantity };
          return next;
        }
        return current.length < MAX_LINES ? [...current, item] : current;
      });
      setAnnouncement(`${name} added to cart.`);
      return true;
    },
    [items]
  );
  const updateQuantity = useCallback((key, quantity) => {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return;
    setItems((current) =>
      current.map((item) =>
        identity(item) === key ? { ...item, quantity } : item
      )
    );
  }, []);
  const removeItem = useCallback(
    (key) =>
      setItems((current) => current.filter((item) => identity(item) !== key)),
    []
  );
  const removePurchasedItems = useCallback((purchasedItems) => {
    const purchased = new Map();
    for (const raw of purchasedItems) {
      const item = canonical(raw);
      if (!item) continue;
      const key = identity(item);
      purchased.set(key, (purchased.get(key) ?? 0) + item.quantity);
    }
    setItems((current) => {
      const next = current.flatMap((item) => {
        const remaining = item.quantity - (purchased.get(identity(item)) ?? 0);
        return remaining > 0 ? [{ ...item, quantity: remaining }] : [];
      });
      persist(next);
      return next;
    });
  }, []);
  const reconcileValidatedCart = useCallback((data) => {
    setValidation({ data, error: null, loading: false });
    if (data.items?.some((item) => item.quantityAdjusted))
      setAnnouncement("Quantity adjusted to the available maximum.");
    setItems((current) => {
      const next = reconcile(current, data);
      persist(next);
      const changed = next.some(
        (item, index) => item.quantity !== current[index].quantity
      );
      if (changed) skipValidationRef.current = true;
      return changed ? next : current;
    });
  }, []);
  const retryValidation = useCallback(
    () => setRetryCount((count) => count + 1),
    []
  );
  const value = useMemo(
    () => ({
      items,
      itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
      addItem,
      updateQuantity,
      removeItem,
      removePurchasedItems,
      identity,
      announcement,
      validation,
      retryValidation,
      reconcileValidatedCart,
    }),
    [
      items,
      addItem,
      updateQuantity,
      removeItem,
      removePurchasedItems,
      announcement,
      validation,
      retryValidation,
      reconcileValidatedCart,
    ]
  );
  return (
    <CartContext.Provider value={value}>
      {children}
      <span className="storefront-sr-only" aria-live="polite">
        {announcement}
      </span>
    </CartContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useCart() {
  return useContext(CartContext);
}
