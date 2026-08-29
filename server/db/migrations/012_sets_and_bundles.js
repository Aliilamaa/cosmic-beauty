const PRE_012_SKU_SYNC = `
  CREATE OR REPLACE FUNCTION sync_catalog_sku() RETURNS trigger AS $$
  BEGIN
    IF TG_TABLE_NAME='catalog_products' THEN
      IF TG_OP='UPDATE' AND OLD.simple_sku IS NOT DISTINCT FROM NEW.simple_sku THEN RETURN NEW; END IF;
      IF TG_OP='UPDATE' AND OLD.simple_sku IS NOT NULL THEN DELETE FROM catalog_skus WHERE product_id=OLD.id; END IF;
      IF NEW.simple_sku IS NOT NULL THEN INSERT INTO catalog_skus(sku,product_id) VALUES (NEW.simple_sku,NEW.id); END IF;
    ELSE
      IF TG_OP='UPDATE' AND OLD.sku IS NOT DISTINCT FROM NEW.sku THEN RETURN NEW; END IF;
      IF TG_OP='UPDATE' THEN DELETE FROM catalog_skus WHERE variant_id=OLD.id; END IF;
      INSERT INTO catalog_skus(sku,variant_id) VALUES (NEW.sku,NEW.id);
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;
`;

const SKU_SYNC = `
  CREATE OR REPLACE FUNCTION sync_catalog_sku() RETURNS trigger AS $$
  BEGIN
    IF TG_TABLE_NAME='catalog_products' THEN
      IF TG_OP='UPDATE' AND OLD.simple_sku IS NOT DISTINCT FROM NEW.simple_sku THEN RETURN NEW; END IF;
      IF TG_OP='UPDATE' AND OLD.simple_sku IS NOT NULL AND NEW.simple_sku IS NOT NULL THEN
        UPDATE catalog_skus SET sku=NEW.simple_sku WHERE product_id=NEW.id;
      ELSIF TG_OP='UPDATE' AND OLD.simple_sku IS NOT NULL THEN
        DELETE FROM catalog_skus WHERE product_id=OLD.id;
      ELSIF NEW.simple_sku IS NOT NULL THEN
        INSERT INTO catalog_skus(sku,product_id) VALUES (NEW.simple_sku,NEW.id);
      END IF;
    ELSE
      IF TG_OP='UPDATE' AND OLD.sku IS NOT DISTINCT FROM NEW.sku THEN RETURN NEW; END IF;
      IF TG_OP='UPDATE' THEN
        UPDATE catalog_skus SET sku=NEW.sku WHERE variant_id=NEW.id;
      ELSE
        INSERT INTO catalog_skus(sku,variant_id) VALUES (NEW.sku,NEW.id);
      END IF;
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;
`;

const PRE_012_ACTIVATION = `
  CREATE OR REPLACE FUNCTION validate_product_activation_for(product_uuid uuid) RETURNS void AS $$
  DECLARE product_record catalog_products%ROWTYPE;
  BEGIN
    PERFORM pg_advisory_xact_lock(2026082300);
    SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
    IF NOT FOUND OR product_record.status<>'active' THEN RETURN; END IF;
    IF product_record.brand_id IS NULL OR product_record.category_id IS NULL OR product_record.description IS NULL OR length(btrim(product_record.description))=0 THEN
      RAISE EXCEPTION 'Active products require a brand, category, and description' USING ERRCODE='23514';
    END IF;
    IF product_record.base_price_cents IS NULL THEN RAISE EXCEPTION 'Active products require a positive base price' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS(SELECT 1 FROM catalog_brands WHERE id=product_record.brand_id AND is_active) OR NOT EXISTS(
      SELECT 1 FROM catalog_categories category LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
      WHERE category.id=product_record.category_id AND category.is_active AND (category.parent_id IS NULL OR parent.is_active)
    ) THEN RAISE EXCEPTION 'Active products require active brand and category references' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS(SELECT 1 FROM product_images WHERE product_id=product_uuid AND archived_at IS NULL AND purged_at IS NULL) THEN
      RAISE EXCEPTION 'Active products require at least one active image' USING ERRCODE='23514';
    END IF;
    IF product_record.sellable_mode='simple' THEN
      IF product_record.simple_sku IS NULL OR NOT EXISTS(SELECT 1 FROM simple_inventory_levels WHERE product_id=product_uuid) THEN
        RAISE EXCEPTION 'Active Simple products require a SKU and inventory level' USING ERRCODE='23514';
      END IF;
    END IF;
    PERFORM validate_variant_integrity_for(product_uuid);
  END;
  $$ LANGUAGE plpgsql;
`;

export async function up(pgm) {
  pgm.addColumns("catalog_products", {
    set_type: { type: "varchar(20)", notNull: true, default: "none" },
  });
  pgm.addConstraint("catalog_products", "catalog_products_set_type_check", {
    check: "set_type IN ('none','custom','ready')",
  });
  pgm.addConstraint("catalog_products", "catalog_products_set_mode_check", {
    check: "set_type='none' OR sellable_mode='simple'",
  });
  pgm.createTable("product_set_components", {
    set_product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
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
    required_quantity: { type: "integer", notNull: true },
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
  pgm.addConstraint("product_set_components", "product_set_components_pk", {
    primaryKey: ["set_product_id", "component_sku"],
  });
  pgm.addConstraint(
    "product_set_components",
    "product_set_components_quantity_check",
    { check: "required_quantity BETWEEN 1 AND 2147483647" }
  );
  pgm.addConstraint(
    "product_set_components",
    "product_set_components_order_check",
    { check: "display_order BETWEEN 0 AND 2147483647" }
  );
  pgm.addConstraint(
    "product_set_components",
    "product_set_components_order_unique",
    { unique: ["set_product_id", "display_order"] }
  );
  pgm.sql(SKU_SYNC);
  pgm.sql(`
    CREATE FUNCTION validate_set_integrity_for(product_uuid uuid) RETURNS void AS $$
    DECLARE product_record catalog_products%ROWTYPE; component_count integer; invalid_count integer;
    BEGIN
      SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
      IF NOT FOUND OR product_record.status<>'active' THEN RETURN; END IF;
      IF product_record.set_type IN ('custom','ready') AND (
        product_record.sellable_mode<>'simple' OR
        EXISTS(SELECT 1 FROM product_option_types WHERE product_id=product_uuid AND is_active) OR
        EXISTS(SELECT 1 FROM product_variants WHERE product_id=product_uuid AND is_active)
      ) THEN RAISE EXCEPTION 'Active Sets require one Product SKU and no active Options or Variations' USING ERRCODE='23514'; END IF;
      IF product_record.set_type<>'custom' THEN RETURN; END IF;
      SELECT count(*) INTO component_count FROM product_set_components WHERE set_product_id=product_uuid;
      IF component_count<2 THEN RAISE EXCEPTION 'Active Custom Sets require at least two distinct components' USING ERRCODE='23514'; END IF;
      SELECT count(*) INTO invalid_count
        FROM product_set_components relation
        JOIN catalog_skus registry ON registry.sku=relation.component_sku
        LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
        LEFT JOIN product_variants variant ON variant.id=registry.variant_id
        LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
       WHERE relation.set_product_id=product_uuid AND (
         simple_product.id=product_uuid OR
         COALESCE(simple_product.set_type,variant_product.set_type)='custom' OR
         CASE WHEN registry.product_id IS NOT NULL THEN
           simple_product.status<>'active' OR simple_product.sellable_mode<>'simple'
         ELSE variant.id IS NULL OR NOT variant.is_active OR variant_product.status<>'active' OR variant_product.sellable_mode<>'configurable' END
       );
      IF invalid_count>0 THEN RAISE EXCEPTION 'Active Custom Set components must be active sellable non-Custom-Set SKUs' USING ERRCODE='23514'; END IF;
    END;
    $$ LANGUAGE plpgsql;

    CREATE FUNCTION enforce_set_integrity() RETURNS trigger AS $$
    DECLARE set_uuid uuid; referenced record;
    BEGIN
      IF TG_TABLE_NAME='product_set_components' THEN
        PERFORM validate_set_integrity_for(COALESCE(NEW.set_product_id,OLD.set_product_id));
      ELSIF TG_TABLE_NAME='catalog_products' THEN
        PERFORM validate_set_integrity_for(NEW.id);
        FOR referenced IN SELECT DISTINCT relation.set_product_id
          FROM product_set_components relation JOIN catalog_skus registry ON registry.sku=relation.component_sku
          WHERE registry.product_id=NEW.id LOOP
          PERFORM validate_set_integrity_for(referenced.set_product_id);
        END LOOP;
      ELSE
        FOR referenced IN SELECT DISTINCT relation.set_product_id
          FROM product_set_components relation JOIN catalog_skus registry ON registry.sku=relation.component_sku
          WHERE registry.variant_id=NEW.id LOOP
          PERFORM validate_set_integrity_for(referenced.set_product_id);
        END LOOP;
      END IF;
      RETURN COALESCE(NEW,OLD);
    END;
    $$ LANGUAGE plpgsql;
    CREATE CONSTRAINT TRIGGER product_set_components_integrity_trigger
      AFTER INSERT OR UPDATE OR DELETE ON product_set_components DEFERRABLE INITIALLY IMMEDIATE
      FOR EACH ROW EXECUTE FUNCTION enforce_set_integrity();
    CREATE CONSTRAINT TRIGGER catalog_products_set_integrity_trigger
      AFTER INSERT OR UPDATE ON catalog_products DEFERRABLE INITIALLY IMMEDIATE
      FOR EACH ROW EXECUTE FUNCTION enforce_set_integrity();
    CREATE CONSTRAINT TRIGGER product_variants_set_integrity_trigger
      AFTER INSERT OR UPDATE ON product_variants DEFERRABLE INITIALLY IMMEDIATE
      FOR EACH ROW EXECUTE FUNCTION enforce_set_integrity();

    CREATE OR REPLACE FUNCTION validate_product_activation_for(product_uuid uuid) RETURNS void AS $$
    DECLARE product_record catalog_products%ROWTYPE;
    BEGIN
      PERFORM pg_advisory_xact_lock(2026082300);
      SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
      IF NOT FOUND OR product_record.status<>'active' THEN RETURN; END IF;
      IF product_record.brand_id IS NULL OR product_record.category_id IS NULL OR product_record.description IS NULL OR length(btrim(product_record.description))=0 THEN
        RAISE EXCEPTION 'Active products require a brand, category, and description' USING ERRCODE='23514';
      END IF;
      IF product_record.base_price_cents IS NULL THEN RAISE EXCEPTION 'Active products require a positive base price' USING ERRCODE='23514'; END IF;
      IF NOT EXISTS(SELECT 1 FROM catalog_brands WHERE id=product_record.brand_id AND is_active) OR NOT EXISTS(
        SELECT 1 FROM catalog_categories category LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
        WHERE category.id=product_record.category_id AND category.is_active AND (category.parent_id IS NULL OR parent.is_active)
      ) THEN RAISE EXCEPTION 'Active products require active brand and category references' USING ERRCODE='23514'; END IF;
      IF NOT EXISTS(SELECT 1 FROM product_images WHERE product_id=product_uuid AND archived_at IS NULL AND purged_at IS NULL) THEN
        RAISE EXCEPTION 'Active products require at least one active image' USING ERRCODE='23514';
      END IF;
      IF product_record.sellable_mode='simple' AND (product_record.simple_sku IS NULL OR
        NOT EXISTS(SELECT 1 FROM simple_inventory_levels WHERE product_id=product_uuid)) THEN
        RAISE EXCEPTION 'Active Simple products require a SKU and inventory level' USING ERRCODE='23514';
      END IF;
      PERFORM validate_variant_integrity_for(product_uuid);
      PERFORM validate_set_integrity_for(product_uuid);
    END;
    $$ LANGUAGE plpgsql;
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM catalog_products WHERE set_type<>'none') OR EXISTS(SELECT 1 FROM product_set_components) THEN
        RAISE EXCEPTION 'Migration 012 rollback requires every product to be Not a Set and no Set components' USING ERRCODE='23514';
      END IF;
    END $$;
    DROP TRIGGER product_variants_set_integrity_trigger ON product_variants;
    DROP TRIGGER catalog_products_set_integrity_trigger ON catalog_products;
    DROP TRIGGER product_set_components_integrity_trigger ON product_set_components;
    DROP FUNCTION enforce_set_integrity();
    DROP FUNCTION validate_set_integrity_for(uuid);
  `);
  pgm.sql(PRE_012_ACTIVATION);
  pgm.sql(PRE_012_SKU_SYNC);
  pgm.dropTable("product_set_components");
  pgm.dropConstraint("catalog_products", "catalog_products_set_mode_check");
  pgm.dropConstraint("catalog_products", "catalog_products_set_type_check");
  pgm.dropColumn("catalog_products", "set_type");
}
