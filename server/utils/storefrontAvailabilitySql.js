export const PUBLIC_AVAILABLE_QUANTITY_SQL = `
  CASE
    WHEN product.set_type = 'custom' THEN COALESCE((
      SELECT min(group_stock.available_quantity)::integer FROM (
        SELECT group_row.id,max(CASE
          WHEN registry.product_id IS NOT NULL THEN
            CASE WHEN component_product.status = 'active'
                      AND component_product.sellable_mode = 'simple'
                      AND component_product.set_type <> 'custom'
                 THEN COALESCE(simple_level.available_quantity, 0) / group_row.required_quantity
                 ELSE 0 END
          ELSE
            CASE WHEN component_variant.is_active
                      AND variant_product.status = 'active'
                      AND variant_product.sellable_mode = 'configurable'
                 THEN COALESCE(variant_level.available_quantity, 0) / group_row.required_quantity
                 ELSE 0 END
        END)::integer available_quantity
      FROM custom_set_component_groups group_row
      LEFT JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
      LEFT JOIN catalog_skus registry ON registry.sku = choice.component_sku
      LEFT JOIN catalog_products component_product ON component_product.id = registry.product_id
      LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id = component_product.id
      LEFT JOIN product_variants component_variant ON component_variant.id = registry.variant_id
      LEFT JOIN catalog_products variant_product ON variant_product.id = component_variant.product_id
      LEFT JOIN inventory_levels variant_level ON variant_level.variant_id = component_variant.id
      WHERE group_row.custom_set_product_id = product.id
      GROUP BY group_row.id
      ) group_stock
    ), 0)
    WHEN product.sellable_mode = 'simple' THEN COALESCE((
      SELECT simple_level.available_quantity
      FROM simple_inventory_levels simple_level
      WHERE simple_level.product_id = product.id
    ), 0)
    ELSE COALESCE((
      SELECT sum(level.available_quantity)::integer
      FROM product_variants variant
      LEFT JOIN inventory_levels level ON level.variant_id = variant.id
      WHERE variant.product_id = product.id AND variant.is_active
    ), 0)
  END
`;
