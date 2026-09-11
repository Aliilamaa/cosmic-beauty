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
  maxQuantityFor: () => null,
  remainingFor: () => null,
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
  const [announcement, setAnnouncement] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const skipValidationRef = useRef(false);
  /**
   * The highest quantity each line may reach, learned from the last
   * authoritative response and held by identity rather than by index.
   *
   * This is the fix for the overshoot. `canIncrement` is computed *relative
   * to the quantity that was validated*, so the instant the customer clicks
   * "+" the basket changes, revalidation starts, and the retained row -- kept
   * on purpose for display continuity -- still says the previous quantity
   * could be incremented. A second click therefore rendered a quantity the
   * client already had the information to refuse, and the server's clamp only
   * pulled it back a round-trip later.
   *
   * effectiveQuantity + remainingQuantity is the same number expressed
   * absolutely: it does not move when the quantity does, so it stays true for
   * the whole in-flight window. A ref, so the state updater below always
   * reads the newest ceiling instead of one captured in a stale closure.
   */
  const limitsRef = useRef(new Map());
  const [limits, setLimits] = useState(() => new Map());
  // Latest-request guard, matching the Revenue and Overview pages: an older
  // response must never overwrite state belonging to a newer basket.
  const sequenceRef = useRef(0);
  const [validation, setValidation] = useState({
    data: null,
    signature: "",
    error: null,
    loading: items.length > 0,
    status: items.length ? "revalidating" : "idle",
  });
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
      const emptyTimer = window.setTimeout(() => {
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
        window.clearTimeout(emptyTimer);
      };
    }
    const signature = signatureOf(items);
    // Revalidating is not the same as invalid. The previous canonical response
    // is kept on screen -- marked busy -- so a quantity edit never turns a real
    // product into "Unavailable item". It is released only when the basket's
    // own line-up changes, because the response's indexes no longer apply.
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
          // isCurrent() is what stops a stale response from regressing a
          // newer basket; the ceilings below are only ever taken from a
          // response that is still the current one.
          if (!isCurrent()) return;
          const next = reconcile(items, data);
          persist(next);
          // A ceiling already learned for a line still in the basket is
          // carried forward: a later response that says nothing about that
          // line must not silently return it to the unbounded state, which
          // would let "+" run past a stock figure the client already knows.
          const ceilings = new Map();
          for (const item of items) {
            const previous = limitsRef.current.get(identity(item));
            if (Number.isInteger(previous))
              ceilings.set(identity(item), previous);
          }
          for (const row of data.items ?? []) {
            const item = items[row.index];
            if (!item || row.status !== "valid") continue;
            if (!Number.isInteger(row.effectiveQuantity)) continue;
            if (Number.isInteger(row.remainingQuantity))
              ceilings.set(
                identity(item),
                row.effectiveQuantity + row.remainingQuantity
              );
            // Without a remaining count the row still says whether one more
            // unit is allowed. Trusting it for exactly that one unit keeps
            // the line bounded: a further unit waits for the next response
            // rather than running free to the 99-unit basket cap.
            else
              ceilings.set(
                identity(item),
                row.canIncrement === true
                  ? row.effectiveQuantity + 1
                  : row.effectiveQuantity
              );
          }
          limitsRef.current = ceilings;
          setLimits(ceilings);
          setValidation({
            data,
            signature,
            error: null,
            loading: false,
            status: "settled",
          });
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
          // A transient failure is not a verdict on the basket: the last valid
          // response stays visible beside the retry affordance.
          if (isCurrent())
            setValidation((current) => ({
              data: current.signature === signature ? current.data : null,
              signature,
              error,
              loading: false,
              status: "failed",
            }));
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
    (candidate, name = "Item", { maxQuantity } = {}) => {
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
      // A caller that already knows a ceiling -- the Shop card's own listing
      // figure, the PDP's own computed ceiling -- hands it in here. It is
      // merged with whatever this line has already learned from validation:
      // the more restrictive of the two always wins, so a stale higher
      // figure on either side can never let a click through the other one
      // would have refused. The merged value is written back to the ref
      // immediately, before this same click's own clamp runs a few lines
      // down -- that is what stops a rapid burst of clicks from ever
      // rendering a quantity above the ceiling and correcting it a round
      // trip later, rather than a fix that only shortens the correction.
      const seed = Number.isInteger(maxQuantity)
        ? Math.min(99, Math.max(0, maxQuantity))
        : null;
      const known = limitsRef.current.get(key);
      const ceiling =
        seed !== null && Number.isInteger(known)
          ? Math.min(known, seed)
          : (seed ?? (Number.isInteger(known) ? known : null));
      if (ceiling !== null && ceiling !== known) {
        limitsRef.current.set(key, ceiling);
        setLimits(new Map(limitsRef.current));
      }
      let added = false;
      setItems((current) => {
        const index = current.findIndex((value) => identity(value) === key);
        // No ceiling known at all -- from this seed or from a previous
        // validation -- falls back to the 99-unit basket cap only, exactly
        // as before: nothing has authorised a number to defend yet, which is
        // the case the very next validateCart response resolves.
        const cap = Number.isInteger(ceiling) ? ceiling : 99;
        if (index >= 0) {
          const currentQuantity = current[index].quantity;
          if (currentQuantity >= cap) return current;
          const quantity = Math.min(cap, currentQuantity + item.quantity);
          if (quantity === currentQuantity) return current;
          added = true;
          const next = [...current];
          next[index] = { ...current[index], quantity };
          return next;
        }
        if (current.length >= MAX_LINES || cap < 1) return current;
        added = true;
        return [
          ...current,
          { ...item, quantity: Math.min(cap, item.quantity) },
        ];
      });
      if (added) setAnnouncement(`${name} added to cart.`);
      return added;
    },
    [items]
  );
  const updateQuantity = useCallback((key, quantity) => {
    if (!Number.isInteger(quantity) || quantity > 99) return;
    // Decrementing below 1 removes the line outright -- the minus button
    // stays enabled at quantity 1 rather than handing that job to the trash
    // button alone, and both routes reach the exact same rule here.
    if (quantity < 1) {
      setItems((current) =>
        current.filter((item) => identity(item) !== key)
      );
      return;
    }
    setItems((current) =>
      current.map((item) => {
        if (identity(item) !== key) return item;
        // Clamped here rather than in the view, so no caller can put a
        // quantity on screen that the client already knows is refused --
        // however fast the button is clicked, and whatever is in flight.
        // The server stays authoritative: this only ever refuses earlier.
        const known = limitsRef.current.get(key);
        // No authoritative ceiling yet, so nothing has authorised a further
        // unit. Reducing a line is always safe and stays allowed; raising one
        // waits for the ceiling rather than assuming the 99-unit basket cap.
        const ceiling = Number.isInteger(known)
          ? Math.min(99, known)
          : Math.min(99, item.quantity);
        return { ...item, quantity: Math.min(quantity, Math.max(1, ceiling)) };
      })
    );
  }, []);
  /** The highest quantity this line may reach, or null until it is known. */
  const maxQuantityFor = useCallback(
    (key) => limits.get(key) ?? null,
    [limits]
  );
  /**
   * Units of this line still addable, counted from the quantity currently on
   * screen so the figure moves with the stepper rather than with the network.
   * The server sends `remainingQuantity` relative to the quantity it
   * validated; adding it back to that quantity recovers the absolute ceiling,
   * and the live quantity is then subtracted exactly once.
   */
  const remainingFor = useCallback(
    (key, quantity) => {
      const ceiling = limits.get(key);
      return Number.isInteger(ceiling) ? Math.max(0, ceiling - quantity) : null;
    },
    [limits]
  );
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
    // Checkout revalidated the same basket, so its response supersedes any
    // request this provider still has in flight.
    sequenceRef.current += 1;
    setValidation((current) => ({
      ...current,
      data,
      error: null,
      loading: false,
      status: "settled",
    }));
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
      maxQuantityFor,
      remainingFor,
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
      maxQuantityFor,
      remainingFor,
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
