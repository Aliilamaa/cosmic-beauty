/** The hard per-line cap the basket enforces regardless of stock. */
export const MAX_LINE_QUANTITY = 99;

/** All cart controls use the same boolean and pending-request guard. */
export function quantityState({ key, quantity, canIncrementFor }) {
  return {
    atMax: !canIncrementFor(key) || quantity >= MAX_LINE_QUANTITY,
  };
}
