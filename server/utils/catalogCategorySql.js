const POSTGRES_PARAMETER = /^\$[1-9]\d*$/;

/**
 * Returns a parameterized subquery containing a category and every descendant.
 *
 * The root expression is deliberately restricted to a PostgreSQL positional
 * parameter. Category IDs remain query values; they can never become SQL text.
 * Plain UNION prevents duplicate IDs and makes the walk terminate safely even
 * if legacy/corrupt category data contains a cycle.
 */
export function categoryDescendantIdsSql(
  rootParameter,
  { activeOnly = false } = {}
) {
  if (!POSTGRES_PARAMETER.test(rootParameter)) {
    throw new TypeError("Category hierarchy root must be a SQL parameter");
  }
  const rootEligibility = activeOnly ? " AND root.is_active" : "";
  const childEligibility = activeOnly ? "WHERE child.is_active" : "";
  return `WITH RECURSIVE descendants AS (
    SELECT root.id
      FROM catalog_categories root
     WHERE root.id=${rootParameter}${rootEligibility}
    UNION
    SELECT child.id
      FROM catalog_categories child
      JOIN descendants parent ON child.parent_id=parent.id
      ${childEligibility}
  )
  SELECT id FROM descendants`;
}
