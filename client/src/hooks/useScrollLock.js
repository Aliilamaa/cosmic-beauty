import { useEffect } from "react";

/**
 * One page scroll lock, shared by every overlay that needs it.
 *
 * Four components used to do this themselves, and each did it the same
 * unsafe way:
 *
 *     const previousOverflow = document.body.style.overflow;
 *     document.body.style.overflow = "hidden";
 *     return () => { document.body.style.overflow = previousOverflow; };
 *
 * That is correct only while exactly one of them is ever open. The moment
 * two overlap -- the cart drawer opened over the menu drawer, the cart
 * opened over the Shop filter sheet -- the second one captures the string
 * the first one wrote. It captures "hidden", and on close it faithfully
 * restores "hidden". The first overlay then closes and restores "", but the
 * order is not guaranteed: unmount in the other order and the body is left
 * permanently `overflow: hidden`. Because body overflow propagates to the
 * viewport, the whole document then refuses to scroll past the first
 * screen, with the rest of the page sitting right there below the fold --
 * the storefront/Cart symptom, and a lock no amount of closing releases.
 *
 * The fix is to make the lock a property of the page rather than of each
 * overlay: count holders, write the style on the first acquire, and restore
 * the value that was there before ANY of them ran on the last release.
 *
 * The lock is applied to documentElement as well as body. body alone is
 * enough to stop the propagated viewport scroll in Chrome and Firefox, but
 * mobile Safari will happily go on scrolling the document, which is half of
 * why a locked page there behaves differently from a locked page anywhere
 * else.
 */

let holders = 0;
let restore = null;

function acquire() {
  holders += 1;
  if (holders > 1) return;
  const root = document.documentElement;
  const { body } = document;
  restore = { root: root.style.overflow, body: body.style.overflow };
  root.style.overflow = "hidden";
  body.style.overflow = "hidden";
}

function release() {
  holders = Math.max(0, holders - 1);
  if (holders > 0 || !restore) return;
  document.documentElement.style.overflow = restore.root;
  document.body.style.overflow = restore.body;
  restore = null;
}

/**
 * Holds the lock for as long as `active` is true and this component is
 * mounted. Releasing is unconditional cleanup, so an overlay that unmounts
 * without running its own close path -- a route change, an error boundary,
 * a parent that stops rendering it -- still gives the page back.
 */
export function useScrollLock(active = true) {
  useEffect(() => {
    if (!active) return undefined;
    acquire();
    return release;
  }, [active]);
}

export default useScrollLock;
