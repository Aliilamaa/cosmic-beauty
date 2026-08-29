import { validateUuid } from "../utils/catalogValidation.js";
import { PUBLIC_AVAILABLE_QUANTITY_SQL } from "../utils/storefrontAvailabilitySql.js";

export function createRecommendationService({ pool }) {
  async function getSimilarProducts(productId, { publicOnly = false } = {}) {
    validateUuid(productId, "Product");
    const result = await pool.query(
      `
      WITH origin AS (
        SELECT p.id,p.category_id,p.brand_id,COALESCE(c.parent_id,c.id) top_category_id
        FROM catalog_products p JOIN catalog_categories c ON c.id=p.category_id WHERE p.id=$1
      )
      SELECT p.id,p.name,p.slug,b.name brand_name,c.name category_name
      FROM origin o JOIN catalog_products p ON p.id<>o.id AND p.status='active'
      JOIN catalog_categories c ON c.id=p.category_id
      JOIN catalog_brands b ON b.id=p.brand_id
      ${publicOnly ? `WHERE (${PUBLIC_AVAILABLE_QUANTITY_SQL.replace(/\bproduct\./g, "p.")})>0` : ""}
      ORDER BY (p.category_id=o.category_id) DESC,
        (COALESCE(c.parent_id,c.id)=o.top_category_id) DESC,
        (p.brand_id=o.brand_id) DESC, lower(p.name),p.id
      LIMIT 6`,
      [productId]
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      brandName: row.brand_name,
      categoryName: row.category_name,
    }));
  }
  return { getSimilarProducts };
}
