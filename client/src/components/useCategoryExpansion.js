import { useCallback, useMemo, useState } from "react";
import { categoryAncestorSlugs } from "../utils/storefrontNavigation.js";

/**
 * Which branches are open.
 *
 * The applied category's ancestors are unioned in whenever that path
 * changes, so arriving with `?category=moisturizer` already applied opens
 * the tree exactly as far as Moisturizer and no further. Everything the
 * customer opens or closes by hand survives until the applied path changes,
 * which is the only event that makes the old answer wrong.
 *
 * Kept beside CategoryTree.jsx rather than inside it so that file exports only
 * components, which is what Fast Refresh needs to reload it reliably.
 */
export function useCategoryExpansion(categories, selected) {
  const ancestors = useMemo(
    () => categoryAncestorSlugs(categories, selected),
    [categories, selected]
  );
  const [expanded, setExpanded] = useState(() => new Set());
  const ancestorKey = ancestors.join("/");
  const [lastAncestorKey, setLastAncestorKey] = useState(null);
  if (lastAncestorKey !== ancestorKey) {
    setLastAncestorKey(ancestorKey);
    if (ancestors.length)
      setExpanded((current) => new Set([...current, ...ancestors]));
  }
  const toggle = useCallback((slug) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(slug)) next.add(slug);
      return next;
    });
  }, []);
  return [expanded, toggle];
}
