/* The one canonical Brand representation.
 *
 * Six endpoints return a Brand -- list, create, update, setActive, logo
 * replace and logo remove -- and before this they each mapped whatever
 * columns their own `RETURNING *` happened to produce. Adding the logo made
 * that untenable: RETURNING cannot join, so a mutation's own returned row can
 * never carry the image's alt text. Rather than bolt a second query shape
 * onto each caller, every path now maps through `publicBrand` and reads the
 * logo through `BRAND_LOGO_JOIN`.
 *
 * The mutation flow is therefore: mutate and bump the version, then re-read
 * the row through `hydrateBrand` on the SAME client before COMMIT. Reading
 * back on the same client sees the uncommitted write and holds the row lock
 * taken by the UPDATE, so the returned Brand is exactly the state that is
 * about to commit -- not a later snapshot that a concurrent writer could
 * already have moved.
 */

/* Storage keys, byte sizes, dimensions and cleanup state are deliberately
   not selected: a client needs the image id to build a URL and the alt text
   to render it, and nothing else. Exposing keys would leak the on-disk
   layout. */
export const BRAND_LOGO_JOIN =
  "LEFT JOIN brand_images logo ON logo.id=brand.logo_image_id";

export const BRAND_LOGO_COLUMNS =
  "logo.id logo_id, logo.alt_text logo_alt_text";

export function publicBrand(row) {
  return {
    id: row.id,
    name: row.name,
    isActive: row.is_active,
    version: row.version,
    draftProductCount:
      row.draft_product_count === undefined
        ? undefined
        : Number(row.draft_product_count ?? 0),
    activeProductCount:
      row.active_product_count === undefined
        ? undefined
        : Number(row.active_product_count ?? 0),
    archivedProductCount:
      row.archived_product_count === undefined
        ? undefined
        : Number(row.archived_product_count ?? 0),
    archivedAt: row.archived_at,
    updatedAt: row.updated_at,
    /* null, never undefined, and never absent: a Brand with no uploaded logo
       is a real state the client has to branch on, and it is the state every
       Brand is in until one is uploaded. */
    logo: row.logo_id ? { id: row.logo_id, altText: row.logo_alt_text } : null,
  };
}

/**
 * Read one Brand in the canonical shape.
 *
 * Takes a queryable (pool or an in-transaction client) rather than closing
 * over the pool, so a mutation can hydrate inside its own transaction.
 * Returns null when the row is absent; callers decide whether that is a 404
 * or an impossibility.
 */
export async function hydrateBrand(queryable, id) {
  const result = await queryable.query(
    `SELECT brand.*, ${BRAND_LOGO_COLUMNS}
       FROM catalog_brands brand
       ${BRAND_LOGO_JOIN}
      WHERE brand.id=$1`,
    [id]
  );
  return result.rowCount ? publicBrand(result.rows[0]) : null;
}
