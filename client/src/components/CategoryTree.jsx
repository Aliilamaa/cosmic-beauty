import { useCallback, useMemo, useState } from "react";
import { categoryAncestorSlugs } from "../utils/storefrontNavigation.js";

/**
 * Shared by Shop's category filter popover and the storefront navbar's
 * category menus, so there is exactly one collapsed-tree/chevron/expansion
 * implementation rather than two that could quietly drift apart.
 */

/* A real downward chevron, not a rotated border corner -- the corner trick
   this replaced could render as a bare diagonal stroke at small sizes,
   which read as a "/" rather than a disclosure marker. `.is-open` rotates
   it in place for the same control's expanded state. */
export function ChevronIcon({ className }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/**
 * The taxonomy as a collapsed tree, at whatever depth the data has.
 *
 * A category with children carries its own expand control, so a parent can
 * be chosen as a filter and opened as a branch independently -- one button
 * doing both would make "show me everything in Skincare" impossible to say
 * without also hiding its subcategories.
 */
export function CategoryTree({
  nodes,
  selected,
  expanded,
  onToggle,
  onSelect,
  depth,
  isSelectable = () => true,
}) {
  return (
    <ul className="storefront-category-tree" role={depth ? "group" : undefined}>
      {nodes.map((node) => {
        const open = expanded.has(node.slug);
        return (
          <li key={node.slug}>
            <div
              className="storefront-category-row"
              style={{ "--filter-depth": depth }}
            >
              {node.children.length ? (
                <button
                  type="button"
                  className="storefront-category-toggle"
                  aria-expanded={open}
                  aria-label={`${open ? "Collapse" : "Expand"} ${node.name}`}
                  onClick={() => onToggle(node.slug)}
                >
                  <ChevronIcon
                    className={`storefront-tree-chevron${open ? " is-open" : ""}`}
                  />
                </button>
              ) : (
                <span
                  className="storefront-category-toggle"
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                className="storefront-category-name"
                disabled={!isSelectable(node)}
                aria-current={selected === node.slug ? "true" : undefined}
                onClick={() => onSelect(node.slug)}
              >
                {node.name}
              </button>
            </div>
            {open && node.children.length ? (
              <CategoryTree
                nodes={node.children}
                selected={selected}
                expanded={expanded}
                onToggle={onToggle}
                onSelect={onSelect}
                depth={depth + 1}
                isSelectable={isSelectable}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Which branches are open.
 *
 * The applied category's ancestors are unioned in whenever that path
 * changes, so arriving with `?category=moisturizer` already applied opens
 * the tree exactly as far as Moisturizer and no further. Everything the
 * customer opens or closes by hand survives until the applied path changes,
 * which is the only event that makes the old answer wrong.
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
