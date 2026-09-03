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
  LEFT JOIN LATERAL (
    SELECT sum(group_price.minimum_price_cents)::bigint custom_minimum_component_cents,
           sum(group_price.maximum_price_cents)::bigint custom_maximum_component_cents
      FROM (
        SELECT group_row.id,
               min(COALESCE(variant.sale_price_cents,variant.regular_price_cents,
                            simple_product.simple_sale_price_cents,simple_product.base_price_cents)::bigint)
                 * group_row.required_quantity minimum_price_cents,
               max(COALESCE(variant.sale_price_cents,variant.regular_price_cents,
                            simple_product.simple_sale_price_cents,simple_product.base_price_cents)::bigint)
                 * group_row.required_quantity maximum_price_cents
          FROM custom_set_component_groups group_row
          JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
          JOIN catalog_skus registry ON registry.sku=choice.component_sku
          LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
          LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=simple_product.id
          LEFT JOIN product_variants variant ON variant.id=registry.variant_id
          LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=variant.id
          LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
         WHERE group_row.custom_set_product_id=product.id AND
           CASE WHEN registry.product_id IS NOT NULL THEN
             simple_product.status='active' AND simple_product.sellable_mode='simple' AND
             simple_product.set_type<>'custom' AND COALESCE(simple_level.available_quantity,0)>=group_row.required_quantity
           ELSE variant.is_active AND variant_product.status='active' AND
             variant_product.sellable_mode='configurable' AND COALESCE(variant_level.available_quantity,0)>=group_row.required_quantity END
         GROUP BY group_row.id,group_row.required_quantity
      ) group_price
  ) custom_pricing ON true
`;

export const PUBLIC_MINIMUM_PRICE_SQL = `CASE
  WHEN product.set_type='custom' THEN CASE product.custom_set_pricing_mode
    WHEN 'manual' THEN product.custom_set_manual_price_cents
    WHEN 'discount' THEN ((custom_pricing.custom_minimum_component_cents::bigint*(10000-product.custom_set_discount_basis_points)+5000)/10000)::integer
    ELSE custom_pricing.custom_minimum_component_cents::integer END
  WHEN product.sellable_mode='configurable' THEN pricing.minimum_price_cents
  ELSE COALESCE(product.simple_sale_price_cents,product.base_price_cents) END`;

export const PUBLIC_MAXIMUM_PRICE_SQL = `CASE
  WHEN product.set_type='custom' THEN CASE product.custom_set_pricing_mode
    WHEN 'manual' THEN product.custom_set_manual_price_cents
    WHEN 'discount' THEN ((custom_pricing.custom_maximum_component_cents::bigint*(10000-product.custom_set_discount_basis_points)+5000)/10000)::integer
    ELSE custom_pricing.custom_maximum_component_cents::integer END
  WHEN product.sellable_mode='configurable' THEN pricing.maximum_price_cents
  ELSE COALESCE(product.simple_sale_price_cents,product.base_price_cents) END`;

export function storefrontSqlForProductAlias(sql, alias) {
  return sql.replace(/\bproduct\./g, `${alias}.`);
}
