/**
 * Shared quantity rules for the three places a cart line is edited: the cart
 * drawer, the Cart page and the Checkout order summary.
 *
 * They exist here rather than in each view so the ceiling cannot drift
 * between surfaces -- the defect this fixes was one surface trusting a figure
 * that had gone stale, and three copies of that judgement would be three
 * chances to get it wrong again.
 */

/** The hard per-line cap the basket enforces regardless of stock. */
export const MAX_LINE_QUANTITY = 99;
export const LOW_STOCK_DISPLAY_THRESHOLD = 3;

/**
 * Whether "+" must be refused, and how many further units may be added.
 *
 * `maxQuantityFor` returns an absolute ceiling learned from the last
 * authoritative response, so it stays true while revalidation is in flight.
 * `row.canIncrement` is only consulted before any ceiling is known, because
 * it is relative to the quantity the server last saw and goes stale the
 * moment the customer clicks.
 *
 * With no ceiling and no row -- a basket restored from storage whose first
 * validation has not landed, or one whose validation failed -- "+" is
 * refused. Nothing has authorised another unit yet, and guessing that one is
 * available is precisely how a quantity above stock reached the screen.
 */
export function quantityState({
  key,
  quantity,
  row,
  maxQuantityFor,
  remainingFor,
}) {
  const ceiling = maxQuantityFor(key);
  const atCeiling =
    ceiling === null ? row?.canIncrement !== true : quantity >= ceiling;
  return {
    atMax: atCeiling || quantity >= MAX_LINE_QUANTITY,
    remaining: remainingFor(key, quantity),
  };
}

/** "1 item remaining" / "2 items remaining", never "1 items remaining". */
export function remainingLabel(remaining) {
  return `${remaining} ${remaining === 1 ? "item" : "items"} remaining`;
}

/** Healthy stock stays private; only the low-stock countdown is displayed. */
export function shouldShowRemaining(remaining) {
  return (
    Number.isInteger(remaining) &&
    remaining >= 0 &&
    remaining <= LOW_STOCK_DISPLAY_THRESHOLD
  );
}
