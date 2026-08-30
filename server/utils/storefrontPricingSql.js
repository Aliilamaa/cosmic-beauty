export const PUBLIC_PRICING_JOIN_SQL = `
  LEFT JOIN LATERAL (
    SELECT min(variant.regular_price_cents) minimum_regular_price_cents,
           max(variant.regular_price_cents) maximum_regular_price_cents,
           min(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) minimum_price_cents,
           max(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) maximum_price_cents,
           COALESCE(bool_or(variant.sale_price_cents IS NOT NULL),false) has_sale
    FROM product_variants variant
    WHERE variant.product_id=product.id AND variant.is_active
  ) pricing ON true
`;

export const PUBLIC_MINIMUM_PRICE_SQL = `CASE WHEN product.sellable_mode='configurable'
  THEN pricing.minimum_price_cents
  ELSE COALESCE(product.simple_sale_price_cents,product.base_price_cents) END`;

export const PUBLIC_MAXIMUM_PRICE_SQL = `CASE WHEN product.sellable_mode='configurable'
  THEN pricing.maximum_price_cents
  ELSE COALESCE(product.simple_sale_price_cents,product.base_price_cents) END`;

export function storefrontSqlForProductAlias(sql, alias) {
  return sql.replace(/\bproduct\./g, `${alias}.`);
}
