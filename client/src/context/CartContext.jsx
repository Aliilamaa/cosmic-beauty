import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

const EMPTY_CART = {
  items: [],
  itemCount: 0,
  addItem: () => false,
  updateQuantity: () => {},
  removeItem: () => {},
  identity: (item) => `${item.slug}:`,
  announcement: "",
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
  const selections = Array.isArray(item.selections) ? item.selections : [];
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

export function CartProvider({ children }) {
  const [items, setItems] = useState(restore);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      /* memory fallback */
    }
  }, [items]);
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
  const value = useMemo(
    () => ({
      items,
      itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
      addItem,
      updateQuantity,
      removeItem,
      identity,
      announcement,
    }),
    [items, addItem, updateQuantity, removeItem, announcement]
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
