const VARIANT_INTEGRITY = `
  CREATE OR REPLACE FUNCTION validate_variant_integrity_for(product_uuid uuid) RETURNS void AS $$
  DECLARE active_types integer; active_variants integer; default_variants integer;
  DECLARE product_status varchar(20); mode varchar(20);
  BEGIN
    SELECT status,sellable_mode INTO product_status,mode FROM catalog_products WHERE id=product_uuid;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT count(*) INTO active_types FROM product_option_types WHERE product_id=product_uuid AND is_active;
    SELECT count(*),count(*) FILTER (WHERE is_default) INTO active_variants,default_variants
      FROM product_variants WHERE product_id=product_uuid AND is_active;

    IF EXISTS (
      SELECT 1 FROM product_variants variant
      JOIN catalog_products product ON product.id=variant.product_id
      LEFT JOIN LATERAL (
        SELECT COALESCE(sum(value.price_adjustment_cents::bigint),0::numeric) adjustment_cents
        FROM variant_option_values assignment
        JOIN product_option_values value ON value.id=assignment.option_value_id
        WHERE assignment.variant_id=variant.id
      ) selected_values ON true
      WHERE variant.product_id=product_uuid AND NOT variant.regular_price_is_overridden AND (
        product.base_price_cents IS NULL OR
        product.base_price_cents::bigint+selected_values.adjustment_cents NOT BETWEEN 1 AND 2147483647 OR
        variant.regular_price_cents::bigint<>product.base_price_cents::bigint+selected_values.adjustment_cents
      )
    ) THEN
      RAISE EXCEPTION 'Automatic variant pricing requires a valid calculation basis and consistent calculated price' USING ERRCODE='23514';
    END IF;

    IF mode='simple' THEN
      IF product_status='active' AND (active_types<>0 OR active_variants<>0) THEN
        RAISE EXCEPTION 'Active Simple products cannot have active options or variants' USING ERRCODE='23514';
      END IF;
      RETURN;
    END IF;
    IF active_types=0 AND active_variants>0 AND (
      active_variants<>1 OR default_variants<>1 OR EXISTS (
        SELECT 1 FROM product_variants variant JOIN variant_option_values assignment ON assignment.variant_id=variant.id
        WHERE variant.product_id=product_uuid AND variant.is_active
      )
    ) THEN RAISE EXCEPTION 'Products without options allow only one unassigned Default variant' USING ERRCODE='23514'; END IF;
    IF active_types>0 AND default_variants>0 THEN
      RAISE EXCEPTION 'Default variants are not allowed with active option types' USING ERRCODE='23514';
    END IF;
    IF product_status<>'active' THEN RETURN; END IF;
    IF active_types=0 THEN
      IF active_variants<>1 OR default_variants<>1 THEN
        RAISE EXCEPTION 'Active Configurable products without options require exactly one unassigned Default variant' USING ERRCODE='23514';
      END IF;
    ELSIF active_variants<1 OR EXISTS (
      SELECT 1 FROM product_variants variant WHERE variant.product_id=product_uuid AND variant.is_active AND (
        variant.combination_key<>COALESCE((SELECT string_agg(value.id::text,',' ORDER BY value.id::text)
          FROM variant_option_values assignment
          JOIN product_option_values value ON value.id=assignment.option_value_id AND value.option_type_id=assignment.option_type_id
          JOIN product_option_types option_type ON option_type.id=assignment.option_type_id
          WHERE assignment.variant_id=variant.id AND value.is_active AND option_type.is_active AND option_type.product_id=product_uuid),'') OR
        (SELECT count(*) FROM variant_option_values assignment
          JOIN product_option_values value ON value.id=assignment.option_value_id AND value.option_type_id=assignment.option_type_id
          JOIN product_option_types option_type ON option_type.id=assignment.option_type_id
          WHERE assignment.variant_id=variant.id AND value.is_active AND option_type.is_active AND option_type.product_id=product_uuid)<>active_types
      )
    ) THEN RAISE EXCEPTION 'Each active variant requires exactly one active value for every active option type' USING ERRCODE='23514'; END IF;
    IF EXISTS (SELECT 1 FROM product_variants variant LEFT JOIN inventory_levels level ON level.variant_id=variant.id
      WHERE variant.product_id=product_uuid AND variant.is_active AND level.variant_id IS NULL) THEN
      RAISE EXCEPTION 'Every active variant requires an inventory level' USING ERRCODE='23514';
    END IF;
  END; $$ LANGUAGE plpgsql;
`;

const ACTIVATION = `
  CREATE OR REPLACE FUNCTION validate_product_activation_for(product_uuid uuid) RETURNS void AS $$
  DECLARE product_record catalog_products%ROWTYPE;
  BEGIN
    PERFORM pg_advisory_xact_lock(2026082300);
    SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
    IF NOT FOUND OR product_record.status<>'active' THEN RETURN; END IF;
    IF product_record.brand_id IS NULL OR product_record.category_id IS NULL OR product_record.description IS NULL OR length(btrim(product_record.description))=0 THEN
      RAISE EXCEPTION 'Active products require a brand, category, and description' USING ERRCODE='23514'; END IF;
    IF product_record.sellable_mode='simple' AND product_record.set_type<>'custom' AND product_record.base_price_cents IS NULL THEN
      RAISE EXCEPTION 'Active Simple and Ready Set products require a positive base price' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS(SELECT 1 FROM catalog_brands WHERE id=product_record.brand_id AND is_active) OR NOT EXISTS(
      SELECT 1 FROM catalog_categories category LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
      WHERE category.id=product_record.category_id AND category.is_active AND (category.parent_id IS NULL OR parent.is_active)
    ) THEN RAISE EXCEPTION 'Active products require active brand and category references' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS(SELECT 1 FROM product_images WHERE product_id=product_uuid AND archived_at IS NULL AND purged_at IS NULL) THEN
      RAISE EXCEPTION 'Active products require at least one active image' USING ERRCODE='23514'; END IF;
    IF product_record.sellable_mode='simple' AND product_record.set_type<>'custom' AND (
      product_record.simple_sku IS NULL OR NOT EXISTS(SELECT 1 FROM simple_inventory_levels WHERE product_id=product_uuid)
    ) THEN RAISE EXCEPTION 'Active Simple products require a SKU and inventory level' USING ERRCODE='23514'; END IF;
    PERFORM validate_variant_integrity_for(product_uuid);
    PERFORM validate_set_integrity_for(product_uuid);
  END; $$ LANGUAGE plpgsql;
`;

const SET_INTEGRITY = `
  CREATE OR REPLACE FUNCTION validate_set_integrity_for(product_uuid uuid) RETURNS void AS $$
  DECLARE product_record catalog_products%ROWTYPE; group_count integer; invalid_count integer;
  BEGIN
    SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
    IF NOT FOUND THEN RETURN; END IF;
    IF product_record.set_type='custom' AND (
      product_record.base_price_cents IS NOT NULL OR product_record.simple_sku IS NOT NULL OR
      product_record.simple_sale_price_cents IS NOT NULL OR product_record.simple_low_stock_threshold IS NOT NULL OR
      EXISTS(SELECT 1 FROM simple_inventory_levels WHERE product_id=product_uuid) OR
      EXISTS(SELECT 1 FROM product_option_types WHERE product_id=product_uuid AND is_active) OR
      EXISTS(SELECT 1 FROM product_variants WHERE product_id=product_uuid AND is_active)
    ) THEN RAISE EXCEPTION 'Custom Sets cannot have parent price, SKU, inventory, Options, or Variations' USING ERRCODE='23514'; END IF;
    IF product_record.status<>'active' OR product_record.set_type<>'custom' THEN RETURN; END IF;
    SELECT count(*) INTO group_count FROM custom_set_component_groups WHERE custom_set_product_id=product_uuid;
    IF group_count NOT BETWEEN 2 AND 20 THEN RAISE EXCEPTION 'Active Custom Sets require between 2 and 20 component groups' USING ERRCODE='23514'; END IF;
    SELECT count(*) INTO invalid_count FROM custom_set_component_groups group_row
      WHERE group_row.custom_set_product_id=product_uuid AND NOT EXISTS(
        SELECT 1 FROM custom_set_group_choices choice
        JOIN catalog_skus registry ON registry.sku=choice.component_sku
        LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
        LEFT JOIN product_variants variant ON variant.id=registry.variant_id
        LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
        LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=simple_product.id
        LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=variant.id
        WHERE choice.group_id=group_row.id AND CASE WHEN registry.product_id IS NOT NULL THEN
          simple_product.status='active' AND simple_product.sellable_mode='simple' AND simple_product.set_type<>'custom' AND simple_level.product_id IS NOT NULL
        ELSE variant.is_active AND variant_product.status='active' AND variant_product.sellable_mode='configurable' AND variant_level.variant_id IS NOT NULL END
      );
    IF invalid_count>0 THEN RAISE EXCEPTION 'Every active Custom Set group requires an eligible choice' USING ERRCODE='23514'; END IF;
  END; $$ LANGUAGE plpgsql;
`;

export async function up(pgm) {
  pgm.addColumns("catalog_products", {
    custom_set_pricing_mode: { type: "varchar(20)" },
    custom_set_discount_basis_points: { type: "integer" },
    custom_set_manual_price_cents: { type: "integer" },
  });
  pgm.createTable("custom_set_component_groups", {
    id: { type: "uuid", primaryKey: true },
    custom_set_product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    name: { type: "varchar(160)", notNull: true },
    required_quantity: { type: "integer", notNull: true, default: 1 },
    display_order: { type: "integer", notNull: true },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    created_by_user_id: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
  });
  pgm.addConstraint(
    "custom_set_component_groups",
    "custom_set_groups_values_check",
    {
      check:
        "name=btrim(name) AND length(name)>0 AND required_quantity BETWEEN 1 AND 99 AND display_order BETWEEN 0 AND 19",
    }
  );
  pgm.addConstraint(
    "custom_set_component_groups",
    "custom_set_groups_order_unique",
    { unique: ["custom_set_product_id", "display_order"] }
  );
  pgm.createIndex("custom_set_component_groups", "custom_set_product_id");

  pgm.createTable("custom_set_group_choices", {
    group_id: {
      type: "uuid",
      notNull: true,
      references: "custom_set_component_groups",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    component_sku: {
      type: "varchar(64)",
      notNull: true,
      references: "catalog_skus(sku)",
      onDelete: "RESTRICT",
      onUpdate: "CASCADE",
    },
    display_order: { type: "integer", notNull: true },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    created_by_user_id: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
  });
  pgm.addConstraint("custom_set_group_choices", "custom_set_group_choices_pk", {
    primaryKey: ["group_id", "component_sku"],
  });
  pgm.addConstraint(
    "custom_set_group_choices",
    "custom_set_group_choices_order_check",
    { check: "display_order BETWEEN 0 AND 19" }
  );
  pgm.addConstraint(
    "custom_set_group_choices",
    "custom_set_group_choices_order_unique",
    { unique: ["group_id", "display_order"] }
  );

  pgm.createTable("migration_020_custom_set_legacy_state", {
    product_id: {
      type: "uuid",
      primaryKey: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    base_price_cents: { type: "integer" },
    simple_sku: { type: "varchar(64)" },
    simple_sale_price_cents: { type: "integer" },
    simple_low_stock_threshold: { type: "integer" },
  });

  pgm.sql(`
    SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO migration_020_custom_set_legacy_state(product_id,base_price_cents,simple_sku,simple_sale_price_cents,simple_low_stock_threshold)
      SELECT id,base_price_cents,simple_sku,simple_sale_price_cents,simple_low_stock_threshold FROM catalog_products WHERE set_type='custom';
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM catalog_products product JOIN simple_inventory_levels level ON level.product_id=product.id
        WHERE product.set_type='custom' AND (level.on_hand_quantity<>0 OR level.reserved_quantity<>0)) THEN
        RAISE EXCEPTION 'Migration 020 cannot convert a Custom Set with parent inventory or reservations';
      END IF;
      IF EXISTS(SELECT 1 FROM product_set_components WHERE required_quantity NOT BETWEEN 1 AND 99 OR display_order NOT BETWEEN 0 AND 19) OR
         EXISTS(SELECT 1 FROM product_set_components GROUP BY set_product_id HAVING count(*)>20) THEN
        RAISE EXCEPTION 'Migration 020 cannot represent an existing Custom Set outside the new group limits';
      END IF;
    END $$;
    INSERT INTO custom_set_component_groups(id,custom_set_product_id,name,required_quantity,display_order,created_by_user_id)
      SELECT (substr(md5(relation.set_product_id::text||':'||relation.component_sku),1,8)||'-'||substr(md5(relation.set_product_id::text||':'||relation.component_sku),9,4)||'-4'||substr(md5(relation.set_product_id::text||':'||relation.component_sku),14,3)||'-8'||substr(md5(relation.set_product_id::text||':'||relation.component_sku),18,3)||'-'||substr(md5(relation.set_product_id::text||':'||relation.component_sku),21,12))::uuid,
             relation.set_product_id,COALESCE(simple_product.name,variant_product.name,relation.component_sku),relation.required_quantity,relation.display_order,relation.created_by_user_id
        FROM product_set_components relation JOIN catalog_skus registry ON registry.sku=relation.component_sku
        LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
        LEFT JOIN product_variants variant ON variant.id=registry.variant_id
        LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id;
    INSERT INTO custom_set_group_choices(group_id,component_sku,display_order,created_by_user_id)
      SELECT group_row.id,relation.component_sku,0,relation.created_by_user_id FROM product_set_components relation
      JOIN custom_set_component_groups group_row ON group_row.custom_set_product_id=relation.set_product_id AND group_row.display_order=relation.display_order;
    UPDATE catalog_products product SET
      custom_set_pricing_mode=CASE WHEN product.simple_sale_price_cents IS NOT NULL THEN 'manual'
        WHEN product.base_price_cents IS NULL THEN 'automatic'
        WHEN product.base_price_cents=(SELECT COALESCE(sum(COALESCE(variant.sale_price_cents,variant.regular_price_cents,simple_product.simple_sale_price_cents,simple_product.base_price_cents)*relation.required_quantity),0)
          FROM product_set_components relation JOIN catalog_skus registry ON registry.sku=relation.component_sku
          LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
          LEFT JOIN product_variants variant ON variant.id=registry.variant_id WHERE relation.set_product_id=product.id) THEN 'automatic' ELSE 'manual' END,
      custom_set_manual_price_cents=CASE WHEN product.simple_sale_price_cents IS NOT NULL THEN product.simple_sale_price_cents
        WHEN product.base_price_cents IS NOT NULL AND product.base_price_cents<>(SELECT COALESCE(sum(COALESCE(variant.sale_price_cents,variant.regular_price_cents,simple_product.simple_sale_price_cents,simple_product.base_price_cents)*relation.required_quantity),0)
          FROM product_set_components relation JOIN catalog_skus registry ON registry.sku=relation.component_sku
          LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
          LEFT JOIN product_variants variant ON variant.id=registry.variant_id WHERE relation.set_product_id=product.id) THEN product.base_price_cents ELSE NULL END,
      base_price_cents=NULL,simple_sku=NULL,simple_sale_price_cents=NULL,simple_low_stock_threshold=NULL
      WHERE product.set_type='custom';
    SELECT set_config('cosmic_beauty.catalog_delete_scope','mode_conversion',true);
    DELETE FROM simple_inventory_levels level USING catalog_products product WHERE level.product_id=product.id AND product.set_type='custom';
    ALTER TABLE product_set_components RENAME TO migration_020_legacy_product_set_components;
    CREATE VIEW product_set_components AS
      SELECT group_row.custom_set_product_id set_product_id,choice.component_sku,
             group_row.required_quantity,group_row.display_order,
             choice.created_at,choice.created_by_user_id
        FROM custom_set_component_groups group_row
        JOIN custom_set_group_choices choice ON choice.group_id=group_row.id;
  `);

  pgm.addConstraint(
    "catalog_products",
    "catalog_products_custom_set_pricing_check",
    {
      check: `(set_type<>'custom' AND custom_set_pricing_mode IS NULL AND custom_set_discount_basis_points IS NULL AND custom_set_manual_price_cents IS NULL) OR
      (set_type='custom' AND base_price_cents IS NULL AND simple_sku IS NULL AND simple_sale_price_cents IS NULL AND simple_low_stock_threshold IS NULL AND (
        (custom_set_pricing_mode='automatic' AND custom_set_discount_basis_points IS NULL AND custom_set_manual_price_cents IS NULL) OR
        (custom_set_pricing_mode='discount' AND custom_set_discount_basis_points BETWEEN 1 AND 9999 AND custom_set_manual_price_cents IS NULL) OR
        (custom_set_pricing_mode='manual' AND custom_set_discount_basis_points IS NULL AND custom_set_manual_price_cents>0)))`,
    }
  );

  pgm.dropConstraint("order_items", "order_items_money_check");
  pgm.alterColumn("order_items", "sku_snapshot", { notNull: false });
  pgm.addColumns("order_items", {
    pricing_mode_snapshot: { type: "varchar(20)" },
    calculated_component_total_cents: { type: "integer" },
    discount_basis_points_snapshot: { type: "integer" },
    manual_price_cents_snapshot: { type: "integer" },
  });
  pgm.sql(`UPDATE order_items SET pricing_mode_snapshot='manual',
    calculated_component_total_cents=regular_price_cents,
    manual_price_cents_snapshot=unit_price_cents
    WHERE set_type_snapshot='custom'`);
  pgm.addConstraint("order_items", "order_items_sku_snapshot_check", {
    check: "set_type_snapshot='custom' OR sku_snapshot IS NOT NULL",
  });
  pgm.addConstraint("order_items", "order_items_money_check", {
    check: `regular_price_cents>0 AND unit_price_cents>0 AND quantity BETWEEN 1 AND 99 AND
    line_total_cents=unit_price_cents::bigint*quantity AND line_total_cents<=9007199254740991 AND
    ((set_type_snapshot='custom' AND calculated_component_total_cents=regular_price_cents AND (
      (pricing_mode_snapshot='automatic' AND discount_basis_points_snapshot IS NULL AND manual_price_cents_snapshot IS NULL AND sale_price_cents IS NULL AND unit_price_cents=calculated_component_total_cents) OR
      (pricing_mode_snapshot='discount' AND discount_basis_points_snapshot BETWEEN 1 AND 9999 AND manual_price_cents_snapshot IS NULL AND sale_price_cents=unit_price_cents AND unit_price_cents=((calculated_component_total_cents::bigint*(10000-discount_basis_points_snapshot)+5000)/10000)::integer) OR
      (pricing_mode_snapshot='manual' AND discount_basis_points_snapshot IS NULL AND manual_price_cents_snapshot>0 AND (sale_price_cents IS NULL OR sale_price_cents=unit_price_cents) AND unit_price_cents=manual_price_cents_snapshot))) OR
     (set_type_snapshot<>'custom' AND pricing_mode_snapshot IS NULL AND calculated_component_total_cents IS NULL AND
      discount_basis_points_snapshot IS NULL AND manual_price_cents_snapshot IS NULL AND
      unit_price_cents=COALESCE(sale_price_cents,regular_price_cents) AND
      (sale_price_cents IS NULL OR (sale_price_cents>0 AND sale_price_cents<regular_price_cents))))`,
  });
  pgm.addColumns("order_item_components", {
    group_id_snapshot: { type: "uuid" },
    group_name_snapshot: { type: "varchar(160)" },
    regular_price_cents_snapshot: { type: "integer" },
    sale_price_cents_snapshot: { type: "integer" },
    effective_price_cents_snapshot: { type: "integer" },
  });
  pgm.sql(`${SET_INTEGRITY}${VARIANT_INTEGRITY}${ACTIVATION}
    DROP TRIGGER product_set_components_integrity_trigger ON migration_020_legacy_product_set_components;
    CREATE OR REPLACE FUNCTION enforce_set_integrity() RETURNS trigger AS $$
    DECLARE product_uuid uuid; referenced record;
    BEGIN
      IF TG_TABLE_NAME='custom_set_component_groups' THEN
        product_uuid:=COALESCE(NEW.custom_set_product_id,OLD.custom_set_product_id);
        PERFORM validate_set_integrity_for(product_uuid);
      ELSIF TG_TABLE_NAME='custom_set_group_choices' THEN
        SELECT custom_set_product_id INTO product_uuid FROM custom_set_component_groups
          WHERE id=COALESCE(NEW.group_id,OLD.group_id);
        PERFORM validate_set_integrity_for(product_uuid);
      ELSIF TG_TABLE_NAME='catalog_products' THEN
        PERFORM validate_set_integrity_for(NEW.id);
        FOR referenced IN SELECT DISTINCT group_row.custom_set_product_id
          FROM custom_set_component_groups group_row
          JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
          JOIN catalog_skus registry ON registry.sku=choice.component_sku
          WHERE registry.product_id=NEW.id LOOP
          PERFORM validate_set_integrity_for(referenced.custom_set_product_id);
        END LOOP;
      ELSE
        FOR referenced IN SELECT DISTINCT group_row.custom_set_product_id
          FROM custom_set_component_groups group_row
          JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
          JOIN catalog_skus registry ON registry.sku=choice.component_sku
          WHERE registry.variant_id=NEW.id LOOP
          PERFORM validate_set_integrity_for(referenced.custom_set_product_id);
        END LOOP;
      END IF;
      RETURN COALESCE(NEW,OLD);
    END; $$ LANGUAGE plpgsql;
    CREATE CONSTRAINT TRIGGER custom_set_groups_integrity_trigger
      AFTER INSERT OR UPDATE OR DELETE ON custom_set_component_groups DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION enforce_set_integrity();
    CREATE CONSTRAINT TRIGGER custom_set_choices_integrity_trigger
      AFTER INSERT OR UPDATE OR DELETE ON custom_set_group_choices DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION enforce_set_integrity();
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TRIGGER custom_set_choices_integrity_trigger ON custom_set_group_choices;
    DROP TRIGGER custom_set_groups_integrity_trigger ON custom_set_component_groups;
  `);
  pgm.sql(`SET CONSTRAINTS ALL DEFERRED; DO $$ BEGIN
    IF EXISTS(SELECT 1 FROM catalog_products product WHERE product.set_type='custom' AND NOT EXISTS(SELECT 1 FROM migration_020_custom_set_legacy_state legacy WHERE legacy.product_id=product.id)) OR
       EXISTS(SELECT 1 FROM custom_set_component_groups group_row WHERE (SELECT count(*) FROM custom_set_group_choices choice WHERE choice.group_id=group_row.id)<>1) OR
       EXISTS(SELECT 1 FROM order_items WHERE set_type_snapshot='custom' AND sku_snapshot IS NULL) OR
       EXISTS(SELECT 1 FROM catalog_products WHERE sellable_mode='configurable' AND base_price_cents IS NULL) THEN
      RAISE EXCEPTION 'Migration 020 rollback would lose Custom Set choice or order snapshot data';
    END IF;
    DROP VIEW product_set_components;
    ALTER TABLE migration_020_legacy_product_set_components RENAME TO product_set_components;
    DELETE FROM product_set_components;
    INSERT INTO product_set_components
      (set_product_id,component_sku,required_quantity,display_order,created_at,created_by_user_id)
      SELECT group_row.custom_set_product_id,choice.component_sku,group_row.required_quantity,
             group_row.display_order,choice.created_at,choice.created_by_user_id
        FROM custom_set_component_groups group_row
        JOIN custom_set_group_choices choice ON choice.group_id=group_row.id;
    WITH component_totals AS (
      SELECT group_row.custom_set_product_id product_id,
             sum(COALESCE(variant.sale_price_cents,variant.regular_price_cents,
                          simple_product.simple_sale_price_cents,simple_product.base_price_cents)
                 * group_row.required_quantity)::integer component_total_cents
        FROM custom_set_component_groups group_row
        JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
        JOIN catalog_skus registry ON registry.sku=choice.component_sku
        LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
        LEFT JOIN product_variants variant ON variant.id=registry.variant_id
       GROUP BY group_row.custom_set_product_id
    )
    UPDATE catalog_products product SET
      base_price_cents=CASE
        WHEN product.custom_set_pricing_mode='manual' AND
             product.custom_set_manual_price_cents=legacy.simple_sale_price_cents
          THEN legacy.base_price_cents
        WHEN product.custom_set_pricing_mode='manual'
          THEN product.custom_set_manual_price_cents
        ELSE COALESCE(total.component_total_cents,legacy.base_price_cents)
      END,
      simple_sku=legacy.simple_sku,
      simple_sale_price_cents=CASE
        WHEN product.custom_set_pricing_mode='manual' AND
             product.custom_set_manual_price_cents=legacy.simple_sale_price_cents
          THEN legacy.simple_sale_price_cents
        WHEN product.custom_set_pricing_mode='discount'
          THEN ((total.component_total_cents::bigint*(10000-product.custom_set_discount_basis_points)+5000)/10000)::integer
        ELSE NULL
      END,
      simple_low_stock_threshold=legacy.simple_low_stock_threshold
      FROM migration_020_custom_set_legacy_state legacy
      LEFT JOIN component_totals total ON total.product_id=legacy.product_id
      WHERE legacy.product_id=product.id;
    INSERT INTO simple_inventory_levels(product_id,updated_by_user_id)
      SELECT product.id,product.updated_by_user_id FROM catalog_products product WHERE product.set_type='custom' ON CONFLICT DO NOTHING;
  END $$;`);
  pgm.sql(`CREATE CONSTRAINT TRIGGER product_set_components_integrity_trigger
    AFTER INSERT OR UPDATE OR DELETE ON product_set_components DEFERRABLE INITIALLY IMMEDIATE
    FOR EACH ROW EXECUTE FUNCTION enforce_set_integrity();`);
  pgm.sql(`
    CREATE OR REPLACE FUNCTION validate_set_integrity_for(product_uuid uuid) RETURNS void AS $$
    DECLARE product_record catalog_products%ROWTYPE; component_count integer; invalid_count integer;
    BEGIN
      SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
      IF NOT FOUND OR product_record.status<>'active' THEN RETURN; END IF;
      IF product_record.set_type IN ('custom','ready') AND (product_record.sellable_mode<>'simple' OR
        EXISTS(SELECT 1 FROM product_option_types WHERE product_id=product_uuid AND is_active) OR
        EXISTS(SELECT 1 FROM product_variants WHERE product_id=product_uuid AND is_active)) THEN
        RAISE EXCEPTION 'Active Sets require one Product SKU and no active Options or Variations' USING ERRCODE='23514'; END IF;
      IF product_record.set_type<>'custom' THEN RETURN; END IF;
      SELECT count(*) INTO component_count FROM product_set_components WHERE set_product_id=product_uuid;
      IF component_count<2 THEN RAISE EXCEPTION 'Active Custom Sets require at least two distinct components' USING ERRCODE='23514'; END IF;
      SELECT count(*) INTO invalid_count FROM product_set_components relation
        JOIN catalog_skus registry ON registry.sku=relation.component_sku
        LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
        LEFT JOIN product_variants variant ON variant.id=registry.variant_id
        LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
        WHERE relation.set_product_id=product_uuid AND (simple_product.id=product_uuid OR
          COALESCE(simple_product.set_type,variant_product.set_type)='custom' OR
          CASE WHEN registry.product_id IS NOT NULL THEN simple_product.status<>'active' OR simple_product.sellable_mode<>'simple'
          ELSE variant.id IS NULL OR NOT variant.is_active OR variant_product.status<>'active' OR variant_product.sellable_mode<>'configurable' END);
      IF invalid_count>0 THEN RAISE EXCEPTION 'Active Custom Set components must be active sellable non-Custom-Set SKUs' USING ERRCODE='23514'; END IF;
    END; $$ LANGUAGE plpgsql;
    CREATE OR REPLACE FUNCTION enforce_set_integrity() RETURNS trigger AS $$
    DECLARE referenced record;
    BEGIN
      IF TG_TABLE_NAME='product_set_components' THEN
        PERFORM validate_set_integrity_for(COALESCE(NEW.set_product_id,OLD.set_product_id));
      ELSIF TG_TABLE_NAME='catalog_products' THEN
        PERFORM validate_set_integrity_for(NEW.id);
        FOR referenced IN SELECT DISTINCT relation.set_product_id FROM product_set_components relation
          JOIN catalog_skus registry ON registry.sku=relation.component_sku WHERE registry.product_id=NEW.id LOOP
          PERFORM validate_set_integrity_for(referenced.set_product_id); END LOOP;
      ELSE
        FOR referenced IN SELECT DISTINCT relation.set_product_id FROM product_set_components relation
          JOIN catalog_skus registry ON registry.sku=relation.component_sku WHERE registry.variant_id=NEW.id LOOP
          PERFORM validate_set_integrity_for(referenced.set_product_id); END LOOP;
      END IF;
      RETURN COALESCE(NEW,OLD);
    END; $$ LANGUAGE plpgsql;
    CREATE OR REPLACE FUNCTION validate_product_activation_for(product_uuid uuid) RETURNS void AS $$
    DECLARE product_record catalog_products%ROWTYPE;
    BEGIN
      PERFORM pg_advisory_xact_lock(2026082300); SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
      IF NOT FOUND OR product_record.status<>'active' THEN RETURN; END IF;
      IF product_record.brand_id IS NULL OR product_record.category_id IS NULL OR product_record.description IS NULL OR length(btrim(product_record.description))=0 THEN
        RAISE EXCEPTION 'Active products require a brand, category, and description' USING ERRCODE='23514'; END IF;
      IF product_record.base_price_cents IS NULL THEN RAISE EXCEPTION 'Active products require a positive base price' USING ERRCODE='23514'; END IF;
      IF NOT EXISTS(SELECT 1 FROM catalog_brands WHERE id=product_record.brand_id AND is_active) OR NOT EXISTS(
        SELECT 1 FROM catalog_categories category LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
        WHERE category.id=product_record.category_id AND category.is_active AND (category.parent_id IS NULL OR parent.is_active)) THEN
        RAISE EXCEPTION 'Active products require active brand and category references' USING ERRCODE='23514'; END IF;
      IF NOT EXISTS(SELECT 1 FROM product_images WHERE product_id=product_uuid AND archived_at IS NULL AND purged_at IS NULL) THEN
        RAISE EXCEPTION 'Active products require at least one active image' USING ERRCODE='23514'; END IF;
      IF product_record.sellable_mode='simple' AND (product_record.simple_sku IS NULL OR NOT EXISTS(SELECT 1 FROM simple_inventory_levels WHERE product_id=product_uuid)) THEN
        RAISE EXCEPTION 'Active Simple products require a SKU and inventory level' USING ERRCODE='23514'; END IF;
      PERFORM validate_variant_integrity_for(product_uuid); PERFORM validate_set_integrity_for(product_uuid);
    END; $$ LANGUAGE plpgsql;
  `);
  pgm.dropColumns("order_item_components", [
    "group_id_snapshot",
    "group_name_snapshot",
    "regular_price_cents_snapshot",
    "sale_price_cents_snapshot",
    "effective_price_cents_snapshot",
  ]);
  pgm.dropConstraint("order_items", "order_items_money_check");
  pgm.dropConstraint("order_items", "order_items_sku_snapshot_check");
  pgm.dropColumns("order_items", [
    "pricing_mode_snapshot",
    "calculated_component_total_cents",
    "discount_basis_points_snapshot",
    "manual_price_cents_snapshot",
  ]);
  pgm.alterColumn("order_items", "sku_snapshot", { notNull: true });
  pgm.addConstraint("order_items", "order_items_money_check", {
    check:
      "regular_price_cents>0 AND (sale_price_cents IS NULL OR (sale_price_cents>0 AND sale_price_cents<regular_price_cents)) AND unit_price_cents=COALESCE(sale_price_cents,regular_price_cents) AND quantity BETWEEN 1 AND 99 AND line_total_cents=unit_price_cents::bigint*quantity AND line_total_cents<=9007199254740991",
  });
  pgm.dropTable("migration_020_custom_set_legacy_state");
  pgm.dropTable("custom_set_group_choices");
  pgm.dropTable("custom_set_component_groups");
  pgm.dropConstraint(
    "catalog_products",
    "catalog_products_custom_set_pricing_check"
  );
  pgm.dropColumns("catalog_products", [
    "custom_set_pricing_mode",
    "custom_set_discount_basis_points",
    "custom_set_manual_price_cents",
  ]);
}
