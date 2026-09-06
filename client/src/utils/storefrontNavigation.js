/**
 * Presentation helpers for the storefront shell's category navigation.
 *
 * Cosmic Beauty's taxonomy is unlimited in depth and stays that way. These
 * helpers only decide what the *shell* shows: root categories, and their
 * immediate children inside a disclosure. Nothing here alters, flattens or
 * truncates the data -- deeper descendants remain in the payload and remain
 * reachable through Shop, whose filter tree renders the taxonomy recursively
 * at any depth. A category at depth three is absent from the header for the
 * same reason a book's spine does not list every chapter.
 */

/**
 * How many roots sit inline in the full desktop bar before More takes over.
 *
 * Three, not five. The header is a centred wordmark flanked by two equal
 * tracks, so the bar's budget is half the row minus the wordmark -- roughly
 * 480px at 1280 and 560px at the 1440 cap, not the whole left half. Five
 * roots plus Shop, More and About Us measured past 600px, which is what
 * pushed the wordmark off centre and collided with it. Nothing is lost: the
 * remaining roots move into the existing More disclosure, which is the
 * behaviour that already exists for a large taxonomy.
 */
export const MAX_INLINE_ROOTS = 3;

/** Active roots in the order the Admin configured, each with its children. */
export function rootsWithChildren(categories = []) {
  const roots = categories
    .filter((category) => !category.parentSlug)
    .sort((left, right) => left.displayOrder - right.displayOrder);
  return roots.map((root) => ({
    ...root,
    children: categories
      .filter((category) => category.parentSlug === root.slug)
      .sort((left, right) => left.displayOrder - right.displayOrder),
  }));
}

/**
 * Splits the roots into the ones the bar shows inline and the remainder that
 * collapses under More, so a large taxonomy can never break the layout.
 */
export function splitRootsForBar(roots, limit = MAX_INLINE_ROOTS) {
  return roots.length > limit
    ? { inline: roots.slice(0, limit), overflow: roots.slice(limit) }
    : { inline: roots, overflow: [] };
}

export const shopPathForCategory = (slug) => `/shop?category=${slug}`;
