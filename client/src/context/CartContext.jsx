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
  canAddItem: () => true,
  canIncrementFor: () => false,
  removeItem: () => {},
  removePurchasedItems: () => {},
  identity: (item) => `${item.slug}:`,
  announcement: "",
  validation: {
    data: null,
    signature: "",
    error: null,
    loading: false,
    status: "idle",
  },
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
  if (
    item.componentSelections !== undefined &&
    !Array.isArray(item.componentSelections)
  )
    return null;
  const componentSelections = item.componentSelections ?? [];
  if (
    componentSelections.length > 20 ||
    componentSelections.some(
      (value) =>
        !value ||
        !UUID_PATTERN.test(value.groupId) ||
        typeof value.sku !== "string" ||
        !value.sku.trim() ||
        value.sku.length > 64
    )
  )
    return null;
  const groupIds = new Set(
    componentSelections.map(({ groupId }) => groupId.toLowerCase())
  );
  if (groupIds.size !== componentSelections.length) return null;
  return {
    slug: item.slug,
    quantity: item.quantity,
    selections: selections
      .map(({ optionTypeId, optionValueId }) => ({
        optionTypeId: optionTypeId.toLowerCase(),
        optionValueId: optionValueId.toLowerCase(),
      }))
      .sort((a, b) => a.optionTypeId.localeCompare(b.optionTypeId)),
    ...(componentSelections.length
      ? {
          componentSelections: componentSelections
            .map(({ groupId, sku }) => ({
              groupId: groupId.toLowerCase(),
              sku: sku.trim().toUpperCase(),
            }))
            .sort((a, b) => a.groupId.localeCompare(b.groupId)),
        }
      : {}),
  };
}

function identity(item) {
  return `${item.slug}:${item.selections.map((value) => `${value.optionTypeId}=${value.optionValueId}`).join(",")}:${(item.componentSelections ?? []).map((value) => `${value.groupId}=${value.sku}`).join(",")}`;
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

// A validated response is addressed by line index, so it only describes the
// exact basket it was computed for. Holding the signature alongside the data
// lets the provider keep showing real product information while a request is
// in flight, and drop it the moment the basket itself changes and those
// indexes would point at the wrong lines.
function signatureOf(items) {
  return items.map(identity).join("|");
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
  const itemsRef = useRef(items);
  const [announcement, setAnnouncement] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const skipValidationRef = useRef(false);
  const [incrementable, setIncrementable] = useState(() => new Set());
  const incrementableRef = useRef(new Set());
  // ponytail: one pending cart request blocks all increases; per-line requests
  // can replace this if independent cart edits become necessary.
  const [pending, setPending] = useState(items.length > 0);
  const pendingRef = useRef(items.length > 0);
  const sequenceRef = useRef(0);
  const [validation, setValidation] = useState({
    data: null,
    signature: "",
    error: null,
    loading: items.length > 0,
    status: items.length ? "revalidating" : "idle",
  });

  const replaceItems = useCallback((next) => {
    // Lock synchronously: two handlers in the same render cannot both add.
    sequenceRef.current += 1;
    skipValidationRef.current = false;
    pendingRef.current = next.length > 0;
    setPending(pendingRef.current);
    itemsRef.current = next;
    setItems(next);
  }, []);

  const acceptValidation = useCallback((data, requested) => {
    const next = reconcile(requested, data);
    const allowed = new Set(
      (data.items ?? [])
        .filter(
          (row) =>
            row.status === "valid" &&
            row.canIncrement === true &&
            next[row.index]?.quantity < 99
        )
        .map((row) => identity(next[row.index]))
    );
    incrementableRef.current = allowed;
    setIncrementable(allowed);
    pendingRef.current = false;
    setPending(false);
    persist(next);
    setValidation({
      data,
      signature: signatureOf(next),
      error: null,
      loading: false,
      status: "settled",
    });
    if (data.items?.some((row) => row.quantityAdjusted))
      setAnnouncement("Quantity adjusted because availability changed.");
    if (
      next.some((item, index) => item.quantity !== requested[index].quantity)
    ) {
      skipValidationRef.current = true;
      itemsRef.current = next;
      setItems(next);
    }
  }, []);

  useEffect(() => {
    if (skipValidationRef.current) {
      skipValidationRef.current = false;
      return undefined;
    }
    let active = true;
    const request = ++sequenceRef.current;
    const isCurrent = () => active && request === sequenceRef.current;
    if (!items.length) {
      persist([]);
      const timer = window.setTimeout(() => {
        if (isCurrent())
          setValidation({
            data: null,
            signature: "",
            error: null,
            loading: false,
            status: "idle",
          });
      }, 0);
      return () => {
        active = false;
        window.clearTimeout(timer);
      };
    }
    const signature = signatureOf(items);
    const loadingTimer = window.setTimeout(() => {
      if (isCurrent())
        setValidation((current) => ({
          data: current.signature === signature ? current.data : null,
          signature,
          error: null,
          loading: true,
          status: "revalidating",
        }));
    }, 0);
    const timer = window.setTimeout(() => {
      storefrontApi.validateCart(items).then(
        (data) => {
          if (isCurrent()) acceptValidation(data, items);
        },
        (error) => {
          // Release the request lock without changing the last server verdict.
          if (isCurrent()) {
            pendingRef.current = false;
            setPending(false);
            setValidation((current) => ({
              data: current.signature === signature ? current.data : null,
              signature,
              error,
              loading: false,
              status: "failed",
            }));
          }
        }
      );
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(loadingTimer);
      window.clearTimeout(timer);
    };
  }, [items, retryCount, acceptValidation]);

  useEffect(() => {
    const sync = (event) => {
      if (event.key === STORAGE_KEY) replaceItems(restore());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [replaceItems]);

  const canIncrementFor = useCallback(
    (key) => !pending && incrementable.has(key),
    [pending, incrementable]
  );
  const canAddItem = useCallback(
    (candidate) => {
      const item = canonical(candidate);
      if (!item || pending) return false;
      const existing = items.find(
        (value) => identity(value) === identity(item)
      );
      return existing
        ? existing.quantity < 99 && incrementable.has(identity(item))
        : items.length < MAX_LINES;
    },
    [items, pending, incrementable]
  );

  const addItem = useCallback(
    (candidate, name = "Item") => {
      const item = canonical(candidate);
      if (!item || pendingRef.current) return false;
      const current = itemsRef.current;
      const key = identity(item);
      const index = current.findIndex((value) => identity(value) === key);
      if (index < 0 && current.length >= MAX_LINES) {
        setAnnouncement("Cart may contain at most 50 items.");
        return false;
      }
      if (
        index >= 0 &&
        (!incrementableRef.current.has(key) || current[index].quantity >= 99)
      )
        return false;
      const next = [...current];
      if (index >= 0)
        next[index] = {
          ...current[index],
          quantity: Math.min(99, current[index].quantity + item.quantity),
        };
      else next.push(item);
      replaceItems(next);
      setAnnouncement(`${name} added to cart.`);
      return true;
    },
    [replaceItems]
  );

  const updateQuantity = useCallback(
    (key, quantity) => {
      if (!Number.isInteger(quantity) || quantity > 99) return;
      const current = itemsRef.current;
      const item = current.find((value) => identity(value) === key);
      if (!item || quantity === item.quantity) return;
      if (
        quantity > item.quantity &&
        (pendingRef.current || !incrementableRef.current.has(key))
      )
        return;
      replaceItems(
        quantity < 1
          ? current.filter((value) => identity(value) !== key)
          : current.map((value) =>
              identity(value) === key ? { ...value, quantity } : value
            )
      );
    },
    [replaceItems]
  );

  const removeItem = useCallback(
    (key) =>
      replaceItems(itemsRef.current.filter((item) => identity(item) !== key)),
    [replaceItems]
  );
  const removePurchasedItems = useCallback(
    (purchasedItems) => {
      const purchased = new Map();
      for (const raw of purchasedItems) {
        const item = canonical(raw);
        if (!item) continue;
        const key = identity(item);
        purchased.set(key, (purchased.get(key) ?? 0) + item.quantity);
      }
      const next = itemsRef.current.flatMap((item) => {
        const remaining = item.quantity - (purchased.get(identity(item)) ?? 0);
        return remaining > 0 ? [{ ...item, quantity: remaining }] : [];
      });
      persist(next);
      replaceItems(next);
    },
    [replaceItems]
  );

  const reconcileValidatedCart = useCallback(
    (data) => {
      const current = itemsRef.current;
      // Checkout may finish after another cart edit. Only the exact request
      // basket may supply the next action booleans or correct quantities.
      if (
        data.items?.length !== current.length ||
        data.items.some(
          (row, index) =>
            row.index !== index ||
            !row.reference ||
            identity(row.reference) !== identity(current[index]) ||
            row.reference.quantity !== current[index].quantity
        )
      )
        return;
      sequenceRef.current += 1;
      acceptValidation(data, current);
    },
    [acceptValidation]
  );
  const retryValidation = useCallback(() => {
    pendingRef.current = itemsRef.current.length > 0;
    setPending(pendingRef.current);
    sequenceRef.current += 1;
    setRetryCount((count) => count + 1);
  }, []);

  const value = useMemo(
    () => ({
      items,
      itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
      addItem,
      canAddItem,
      updateQuantity,
      canIncrementFor,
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
      canAddItem,
      updateQuantity,
      canIncrementFor,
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
