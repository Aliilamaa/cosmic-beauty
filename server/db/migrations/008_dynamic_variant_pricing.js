const PRIOR_VARIANT_INTEGRITY_FUNCTION = `
  CREATE OR REPLACE FUNCTION validate_variant_integrity_for(product_uuid uuid) RETURNS void AS $$
  DECLARE active_types integer; active_variants integer; default_variants integer; product_status varchar(20);
  BEGIN
    SELECT status INTO product_status FROM catalog_products WHERE id = product_uuid;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT count(*) INTO active_types
      FROM product_option_types WHERE product_id = product_uuid AND is_active;
    SELECT count(*), count(*) FILTER (WHERE is_default)
      INTO active_variants, default_variants
      FROM product_variants WHERE product_id = product_uuid AND is_active;
    IF active_types = 0 AND active_variants > 0 AND (
      active_variants <> 1 OR default_variants <> 1 OR EXISTS (
        SELECT 1 FROM product_variants variant
        JOIN variant_option_values assignment ON assignment.variant_id = variant.id
        WHERE variant.product_id = product_uuid AND variant.is_active
      )
    ) THEN
      RAISE EXCEPTION 'Products without options allow only one unassigned Default variant' USING ERRCODE = '23514';
    END IF;
    IF active_types > 0 AND default_variants > 0 THEN
      RAISE EXCEPTION 'Default variants are not allowed with active option types' USING ERRCODE = '23514';
    END IF;
    IF product_status <> 'active' THEN
      RETURN;
    END IF;
    IF active_types = 0 THEN
      IF active_variants <> 1 OR default_variants <> 1 OR EXISTS (
        SELECT 1 FROM product_variants variant
        JOIN variant_option_values assignment ON assignment.variant_id = variant.id
        WHERE variant.product_id = product_uuid AND variant.is_active
      ) THEN
        RAISE EXCEPTION 'Active products without options require exactly one unassigned Default variant' USING ERRCODE = '23514';
      END IF;
    ELSE
      IF active_variants < 1 OR default_variants <> 0 OR EXISTS (
        SELECT 1 FROM product_variants variant
         WHERE variant.product_id = product_uuid AND variant.is_active AND (
           variant.combination_key <> COALESCE((
             SELECT string_agg(value.id::text, ',' ORDER BY value.id::text)
               FROM variant_option_values assignment
               JOIN product_option_values value
                 ON value.id = assignment.option_value_id
                AND value.option_type_id = assignment.option_type_id
               JOIN product_option_types option_type
                 ON option_type.id = assignment.option_type_id
              WHERE assignment.variant_id = variant.id
                AND value.is_active
                AND option_type.is_active
                AND option_type.product_id = product_uuid
           ), '') OR
           (SELECT count(*) FROM variant_option_values assignment
             JOIN product_option_values value
               ON value.id = assignment.option_value_id
              AND value.option_type_id = assignment.option_type_id
             JOIN product_option_types option_type
               ON option_type.id = assignment.option_type_id
            WHERE assignment.variant_id = variant.id
              AND value.is_active
              AND option_type.is_active
              AND option_type.product_id = product_uuid) <> active_types OR
           (SELECT count(*) FROM variant_option_values assignment
             WHERE assignment.variant_id = variant.id) <> active_types
         )
      ) THEN
        RAISE EXCEPTION 'Each active variant requires exactly one active value for every active option type' USING ERRCODE = '23514';
      END IF;
    END IF;
  END;
  $$ LANGUAGE plpgsql;
`;

const DYNAMIC_VARIANT_INTEGRITY_FUNCTION = `
  CREATE OR REPLACE FUNCTION validate_variant_integrity_for(product_uuid uuid) RETURNS void AS $$
  DECLARE active_types integer; active_variants integer; default_variants integer; product_status varchar(20);
  BEGIN
    SELECT status INTO product_status FROM catalog_products WHERE id = product_uuid;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT count(*) INTO active_types
      FROM product_option_types WHERE product_id = product_uuid AND is_active;
    SELECT count(*), count(*) FILTER (WHERE is_default)
      INTO active_variants, default_variants
      FROM product_variants WHERE product_id = product_uuid AND is_active;
    IF active_types = 0 AND active_variants > 0 AND (
      active_variants <> 1 OR default_variants <> 1 OR EXISTS (
        SELECT 1 FROM product_variants variant
        JOIN variant_option_values assignment ON assignment.variant_id = variant.id
        WHERE variant.product_id = product_uuid AND variant.is_active
      )
    ) THEN
      RAISE EXCEPTION 'Products without options allow only one unassigned Default variant' USING ERRCODE = '23514';
    END IF;
    IF active_types > 0 AND default_variants > 0 THEN
      RAISE EXCEPTION 'Default variants are not allowed with active option types' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1
        FROM product_variants variant
        JOIN catalog_products product ON product.id = variant.product_id
        LEFT JOIN LATERAL (
          SELECT COALESCE(sum(value.price_adjustment_cents::bigint), 0::numeric) adjustment_cents
            FROM variant_option_values assignment
            JOIN product_option_values value ON value.id = assignment.option_value_id
           WHERE assignment.variant_id = variant.id
        ) selected_values ON true
       WHERE variant.product_id = product_uuid
         AND (
           product.base_price_cents IS NULL
           OR product.base_price_cents::bigint + selected_values.adjustment_cents NOT BETWEEN 1 AND 2147483647
           OR (
             NOT variant.regular_price_is_overridden
             AND variant.regular_price_cents::bigint <>
                 product.base_price_cents::bigint + selected_values.adjustment_cents
           )
         )
    ) THEN
      RAISE EXCEPTION 'Variant calculated price is missing, out of range, or inconsistent with automatic pricing' USING ERRCODE = '23514';
    END IF;
    IF product_status <> 'active' THEN
      RETURN;
    END IF;
    IF active_types = 0 THEN
      IF active_variants <> 1 OR default_variants <> 1 OR EXISTS (
        SELECT 1 FROM product_variants variant
        JOIN variant_option_values assignment ON assignment.variant_id = variant.id
        WHERE variant.product_id = product_uuid AND variant.is_active
      ) THEN
        RAISE EXCEPTION 'Active products without options require exactly one unassigned Default variant' USING ERRCODE = '23514';
      END IF;
    ELSE
      IF active_variants < 1 OR default_variants <> 0 OR EXISTS (
        SELECT 1 FROM product_variants variant
         WHERE variant.product_id = product_uuid AND variant.is_active AND (
           variant.combination_key <> COALESCE((
             SELECT string_agg(value.id::text, ',' ORDER BY value.id::text)
               FROM variant_option_values assignment
               JOIN product_option_values value
                 ON value.id = assignment.option_value_id
                AND value.option_type_id = assignment.option_type_id
               JOIN product_option_types option_type
                 ON option_type.id = assignment.option_type_id
              WHERE assignment.variant_id = variant.id
                AND value.is_active
                AND option_type.is_active
                AND option_type.product_id = product_uuid
           ), '') OR
           (SELECT count(*) FROM variant_option_values assignment
             JOIN product_option_values value
               ON value.id = assignment.option_value_id
              AND value.option_type_id = assignment.option_type_id
             JOIN product_option_types option_type
               ON option_type.id = assignment.option_type_id
            WHERE assignment.variant_id = variant.id
              AND value.is_active
              AND option_type.is_active
              AND option_type.product_id = product_uuid) <> active_types OR
           (SELECT count(*) FROM variant_option_values assignment
             WHERE assignment.variant_id = variant.id) <> active_types
         )
      ) THEN
        RAISE EXCEPTION 'Each active variant requires exactly one active value for every active option type' USING ERRCODE = '23514';
      END IF;
    END IF;
  END;
  $$ LANGUAGE plpgsql;
`;

export async function up(pgm) {
  pgm.addColumns("catalog_products", {
    base_price_cents: { type: "integer" },
  });
  pgm.addConstraint("catalog_products", "catalog_products_base_price_check", {
    check: "base_price_cents IS NULL OR base_price_cents > 0",
  });

  pgm.addColumns("product_option_values", {
    price_adjustment_cents: {
      type: "integer",
      notNull: true,
      default: 0,
    },
  });
  pgm.addConstraint(
    "product_option_values",
    "product_option_values_price_adjustment_check",
    { check: "price_adjustment_cents >= 0" }
  );

  pgm.addColumns("product_variants", {
    regular_price_is_overridden: {
      type: "boolean",
      notNull: true,
      default: true,
    },
  });

  pgm.sql(`
    UPDATE catalog_products product
       SET base_price_cents = (
         SELECT variant.regular_price_cents
           FROM product_variants variant
          WHERE variant.product_id = product.id
          ORDER BY
            CASE
              WHEN variant.is_active AND variant.is_default THEN 0
              WHEN variant.is_active THEN 1
              ELSE 2
            END,
            variant.regular_price_cents,
            variant.id
          LIMIT 1
       )
     WHERE EXISTS (
       SELECT 1 FROM product_variants variant WHERE variant.product_id = product.id
     );
  `);

  pgm.sql(DYNAMIC_VARIANT_INTEGRITY_FUNCTION);
}

export async function down(pgm) {
  pgm.sql(PRIOR_VARIANT_INTEGRITY_FUNCTION);
  pgm.dropColumn("product_variants", "regular_price_is_overridden");
  pgm.dropConstraint(
    "product_option_values",
    "product_option_values_price_adjustment_check"
  );
  pgm.dropColumn("product_option_values", "price_adjustment_cents");
  pgm.dropConstraint("catalog_products", "catalog_products_base_price_check");
  pgm.dropColumn("catalog_products", "base_price_cents");
}
