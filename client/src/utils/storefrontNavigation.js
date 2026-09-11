/**
 * Presentation helpers for the storefront shell's category navigation.
 *
 * Cosmic Beauty's taxonomy is unlimited in depth and stays that way. These
 * helpers only decide what the *shell* shows: root categories and the subtree
 * under each, disclosed on demand. Nothing here alters, flattens or truncates
 * the data, and the tree is built by the same function Shop's filter uses, so
 * the header and the filter can never disagree about the taxonomy.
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

/**
 * Active roots in the order the Admin configured, each with its subtree.
 *
 * Now the shared tree rather than one flattened level: the shell shows a
 * root's children, and a child's own children nested beneath it, so a
 * three-deep taxonomy is reachable from the header instead of only from
 * Shop. Same builder Shop's filter uses -- see buildCategoryTree.
 */
export function rootsWithChildren(categories = []) {
  return buildCategoryTree(categories);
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

/**
 * The taxonomy as a tree, at whatever depth the data has.
 *
 * One builder, shared by Shop's filter tree and by the shell's menus, so the
 * two can never disagree about shape or order. Siblings come out in the order
 * the Admin configured. `trail` guards against a cyclic parent chain, which
 * would otherwise recurse forever on corrupt data.
 */
export function buildCategoryTree(categories = []) {
  const children = new Map();
  for (const category of categories) {
    const key = category.parentSlug ?? "root";
    const bucket = children.get(key);
    if (bucket) bucket.push(category);
    else children.set(key, [category]);
  }
  for (const bucket of children.values())
    bucket.sort((left, right) => left.displayOrder - right.displayOrder);

  function branch(parentSlug, trail) {
    return (children.get(parentSlug) ?? [])
      .filter((category) => !trail.has(category.slug))
      .map((category) => ({
        ...category,
        children: branch(category.slug, new Set(trail).add(category.slug)),
      }));
  }
  return branch("root", new Set());
}

/**
 * Slugs of every ancestor of `slug`, nearest parent first.
 *
 * Shop uses it to open a collapsed tree exactly as far as the applied
 * category and no further.
 */
export function categoryAncestorSlugs(categories = [], slug = "") {
  const bySlug = new Map(
    categories.map((category) => [category.slug, category])
  );
  const trail = [];
  const seen = new Set([slug]);
  let current = bySlug.get(slug);
  while (current?.parentSlug && !seen.has(current.parentSlug)) {
    seen.add(current.parentSlug);
    trail.push(current.parentSlug);
    current = bySlug.get(current.parentSlug);
  }
  return trail;
}
