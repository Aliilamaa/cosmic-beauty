const INVENTORY_SOURCES =
  "'manual_adjustment','reservation','reservation_release','dispatch','failed_delivery_return','refund_return','catalog_deletion','catalog_mode_transfer'";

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
      WHERE variant.product_id=product_uuid AND (
        product.base_price_cents IS NULL OR
        product.base_price_cents::bigint+selected_values.adjustment_cents NOT BETWEEN 1 AND 2147483647 OR
        (NOT variant.regular_price_is_overridden AND
         variant.regular_price_cents::bigint<>product.base_price_cents::bigint+selected_values.adjustment_cents)
      )
    ) THEN
      RAISE EXCEPTION 'Variant calculated price is missing, out of range, or inconsistent with automatic pricing' USING ERRCODE='23514';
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
    ) THEN
      RAISE EXCEPTION 'Products without options allow only one unassigned Default variant' USING ERRCODE='23514';
    END IF;
    IF active_types>0 AND default_variants>0 THEN
      RAISE EXCEPTION 'Default variants are not allowed with active option types' USING ERRCODE='23514';
    END IF;
    IF product_status<>'active' THEN RETURN; END IF;
    IF active_types=0 THEN
      IF active_variants<>1 OR default_variants<>1 OR EXISTS (
        SELECT 1 FROM product_variants variant JOIN variant_option_values assignment ON assignment.variant_id=variant.id
        WHERE variant.product_id=product_uuid AND variant.is_active
      ) THEN
        RAISE EXCEPTION 'Active Configurable products without options require exactly one unassigned Default variant' USING ERRCODE='23514';
      END IF;
    ELSIF active_variants<1 OR default_variants<>0 OR EXISTS (
      SELECT 1 FROM product_variants variant WHERE variant.product_id=product_uuid AND variant.is_active AND (
        variant.combination_key<>COALESCE((
          SELECT string_agg(value.id::text,',' ORDER BY value.id::text)
          FROM variant_option_values assignment
          JOIN product_option_values value ON value.id=assignment.option_value_id AND value.option_type_id=assignment.option_type_id
          JOIN product_option_types option_type ON option_type.id=assignment.option_type_id
          WHERE assignment.variant_id=variant.id AND value.is_active AND option_type.is_active
            AND option_type.product_id=product_uuid
        ),'') OR
        (SELECT count(*) FROM variant_option_values assignment
          JOIN product_option_values value ON value.id=assignment.option_value_id AND value.option_type_id=assignment.option_type_id
          JOIN product_option_types option_type ON option_type.id=assignment.option_type_id
          WHERE assignment.variant_id=variant.id AND value.is_active AND option_type.is_active
            AND option_type.product_id=product_uuid)<>active_types OR
        (SELECT count(*) FROM variant_option_values assignment WHERE assignment.variant_id=variant.id)<>active_types
      )
    ) THEN
      RAISE EXCEPTION 'Each active variant requires exactly one active value for every active option type' USING ERRCODE='23514';
    END IF;
  END;
  $$ LANGUAGE plpgsql;
`;

const PRE_011_VARIANT_INTEGRITY = `
  CREATE OR REPLACE FUNCTION validate_variant_integrity_for(product_uuid uuid) RETURNS void AS $$
  DECLARE active_types integer; active_variants integer; default_variants integer; product_status varchar(20);
  BEGIN
    SELECT status INTO product_status FROM catalog_products WHERE id=product_uuid;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT count(*) INTO active_types FROM product_option_types WHERE product_id=product_uuid AND is_active;
    SELECT count(*),count(*) FILTER(WHERE is_default) INTO active_variants,default_variants
      FROM product_variants WHERE product_id=product_uuid AND is_active;
    IF active_types=0 AND active_variants>0 AND (active_variants<>1 OR default_variants<>1 OR EXISTS(
      SELECT 1 FROM product_variants variant JOIN variant_option_values assignment ON assignment.variant_id=variant.id
       WHERE variant.product_id=product_uuid AND variant.is_active)) THEN
      RAISE EXCEPTION 'Products without options allow only one unassigned Default variant' USING ERRCODE='23514';
    END IF;
    IF active_types>0 AND default_variants>0 THEN RAISE EXCEPTION 'Default variants are not allowed with active option types' USING ERRCODE='23514'; END IF;
    IF EXISTS(
      SELECT 1 FROM product_variants variant JOIN catalog_products product ON product.id=variant.product_id
      LEFT JOIN LATERAL(SELECT COALESCE(sum(value.price_adjustment_cents::bigint),0::numeric) adjustment_cents
        FROM variant_option_values assignment JOIN product_option_values value ON value.id=assignment.option_value_id
        WHERE assignment.variant_id=variant.id) selected_values ON true
      WHERE variant.product_id=product_uuid AND (product.base_price_cents IS NULL OR
        product.base_price_cents::bigint+selected_values.adjustment_cents NOT BETWEEN 1 AND 2147483647 OR
        (NOT variant.regular_price_is_overridden AND variant.regular_price_cents::bigint<>product.base_price_cents::bigint+selected_values.adjustment_cents))) THEN
      RAISE EXCEPTION 'Variant calculated price is missing, out of range, or inconsistent with automatic pricing' USING ERRCODE='23514';
    END IF;
    IF product_status<>'active' THEN RETURN; END IF;
    IF active_types=0 THEN
      IF active_variants<>1 OR default_variants<>1 OR EXISTS(SELECT 1 FROM product_variants variant JOIN variant_option_values assignment ON assignment.variant_id=variant.id WHERE variant.product_id=product_uuid AND variant.is_active) THEN
        RAISE EXCEPTION 'Active products without options require exactly one unassigned Default variant' USING ERRCODE='23514';
      END IF;
    ELSIF active_variants<1 OR default_variants<>0 OR EXISTS(
      SELECT 1 FROM product_variants variant WHERE variant.product_id=product_uuid AND variant.is_active AND(
        variant.combination_key<>COALESCE((SELECT string_agg(value.id::text,',' ORDER BY value.id::text)
          FROM variant_option_values assignment JOIN product_option_values value ON value.id=assignment.option_value_id AND value.option_type_id=assignment.option_type_id
          JOIN product_option_types option_type ON option_type.id=assignment.option_type_id
          WHERE assignment.variant_id=variant.id AND value.is_active AND option_type.is_active AND option_type.product_id=product_uuid),'') OR
        (SELECT count(*) FROM variant_option_values assignment JOIN product_option_values value ON value.id=assignment.option_value_id AND value.option_type_id=assignment.option_type_id
          JOIN product_option_types option_type ON option_type.id=assignment.option_type_id WHERE assignment.variant_id=variant.id AND value.is_active AND option_type.is_active AND option_type.product_id=product_uuid)<>active_types OR
        (SELECT count(*) FROM variant_option_values assignment WHERE assignment.variant_id=variant.id)<>active_types)) THEN
      RAISE EXCEPTION 'Each active variant requires exactly one active value for every active option type' USING ERRCODE='23514';
    END IF;
  END; $$ LANGUAGE plpgsql;
`;

const PRE_011_ACTIVATION = `
  CREATE OR REPLACE FUNCTION validate_product_activation_for(product_uuid uuid) RETURNS void AS $$
  DECLARE product_record catalog_products%ROWTYPE;
  BEGIN
    PERFORM pg_advisory_xact_lock(2026082300);
    SELECT * INTO product_record FROM catalog_products WHERE id=product_uuid;
    IF NOT FOUND OR product_record.status<>'active' THEN RETURN; END IF;
    IF product_record.brand_id IS NULL OR product_record.category_id IS NULL OR product_record.description IS NULL OR length(btrim(product_record.description))=0 THEN
      RAISE EXCEPTION 'Active products require a brand, category, and description' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM catalog_brands WHERE id=product_record.brand_id AND is_active) OR NOT EXISTS(
      SELECT 1 FROM catalog_categories category LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
       WHERE category.id=product_record.category_id AND category.is_active AND(category.parent_id IS NULL OR parent.is_active)) THEN
      RAISE EXCEPTION 'Active products require active brand and category references' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM product_images WHERE product_id=product_uuid AND archived_at IS NULL AND purged_at IS NULL) THEN
      RAISE EXCEPTION 'Active products require at least one active image' USING ERRCODE='23514';
    END IF;
    PERFORM validate_variant_integrity_for(product_uuid);
  END; $$ LANGUAGE plpgsql;
`;

const PRE_011_RETAINED_DELETE = `
  CREATE OR REPLACE FUNCTION prevent_retained_catalog_delete() RETURNS trigger AS $$
  DECLARE delete_scope text:=current_setting('cosmic_beauty.catalog_delete_scope',true); owner_product_id uuid; owner_status text; active_variant_delete_allowed boolean:=false;
  BEGIN
    IF TG_TABLE_NAME='product_variants' THEN owner_product_id:=OLD.product_id; SELECT status INTO owner_status FROM catalog_products WHERE id=owner_product_id;
      active_variant_delete_allowed:=delete_scope='variant' AND owner_status='active' AND NOT OLD.is_active;
      IF NOT((delete_scope='product' AND owner_status IN('draft','archived')) OR(delete_scope='variant' AND(owner_status IN('draft','archived') OR active_variant_delete_allowed))) THEN RAISE EXCEPTION 'This catalog record must be archived before deletion' USING ERRCODE='23514'; END IF;
    ELSIF TG_TABLE_NAME='product_option_types' THEN owner_product_id:=OLD.product_id; IF delete_scope<>'product' THEN RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE='23514'; END IF;
    ELSIF TG_TABLE_NAME='product_option_values' THEN SELECT product_id INTO owner_product_id FROM product_option_types WHERE id=OLD.option_type_id; IF delete_scope<>'product' THEN RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE='23514'; END IF;
    ELSIF TG_TABLE_NAME='product_images' THEN owner_product_id:=OLD.product_id; IF delete_scope<>'product' THEN RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE='23514'; END IF;
    ELSIF TG_TABLE_NAME='catalog_products' THEN IF delete_scope<>'product' OR OLD.status NOT IN('draft','archived') OR EXISTS(SELECT 1 FROM product_slug_history WHERE product_id=OLD.id) OR EXISTS(SELECT 1 FROM product_complete_look WHERE product_id=OLD.id OR related_product_id=OLD.id) OR EXISTS(SELECT 1 FROM product_variants WHERE product_id=OLD.id) OR EXISTS(SELECT 1 FROM product_option_types WHERE product_id=OLD.id) OR EXISTS(SELECT 1 FROM product_images WHERE product_id=OLD.id) OR EXISTS(SELECT 1 FROM product_quick_facts WHERE product_id=OLD.id) THEN RAISE EXCEPTION 'This product still has live catalog dependencies or must be archived' USING ERRCODE='23514'; END IF; RETURN OLD;
    END IF;
    IF owner_product_id IS NULL OR NOT EXISTS(SELECT 1 FROM catalog_products WHERE id=owner_product_id AND(status IN('draft','archived') OR active_variant_delete_allowed)) THEN RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END; $$ LANGUAGE plpgsql;
`;

export async function up(pgm) {
  pgm.addColumns("catalog_products", {
    sellable_mode: {
      type: "varchar(20)",
      notNull: true,
      default: "simple",
    },
    simple_sku: { type: "varchar(64)" },
    simple_sale_price_cents: { type: "integer" },
    simple_low_stock_threshold: { type: "integer" },
  });
  pgm.sql(`
    UPDATE catalog_products product SET sellable_mode='configurable'
    WHERE EXISTS (SELECT 1 FROM product_variants variant WHERE variant.product_id=product.id);
    SET CONSTRAINTS ALL IMMEDIATE;
  `);
  pgm.addConstraint(
    "catalog_products",
    "catalog_products_sellable_mode_check",
    {
      check: "sellable_mode IN ('simple','configurable')",
    }
  );
  pgm.addConstraint("catalog_products", "catalog_products_simple_sku_check", {
    check:
      "simple_sku IS NULL OR (simple_sku=upper(btrim(simple_sku)) AND simple_sku~'^[A-Z0-9._-]{2,64}$')",
  });
  pgm.addConstraint("catalog_products", "catalog_products_simple_price_check", {
    check:
      "simple_sale_price_cents IS NULL OR (base_price_cents IS NOT NULL AND simple_sale_price_cents>0 AND simple_sale_price_cents<base_price_cents)",
  });
  pgm.addConstraint(
    "catalog_products",
    "catalog_products_simple_threshold_check",
    {
      check:
        "simple_low_stock_threshold IS NULL OR simple_low_stock_threshold>=0",
    }
  );
  pgm.addConstraint("catalog_products", "catalog_products_mode_fields_check", {
    check:
      "sellable_mode='simple' OR (simple_sku IS NULL AND simple_sale_price_cents IS NULL AND simple_low_stock_threshold IS NULL)",
  });

  pgm.createTable("catalog_skus", {
    sku: { type: "varchar(64)", primaryKey: true },
    product_id: {
      type: "uuid",
      references: "catalog_products",
      onDelete: "CASCADE",
    },
    variant_id: {
      type: "uuid",
      references: "product_variants",
      onDelete: "CASCADE",
    },
  });
  pgm.addConstraint("catalog_skus", "catalog_skus_owner_check", {
    check: "(product_id IS NULL)<>(variant_id IS NULL)",
  });
  pgm.addConstraint("catalog_skus", "catalog_skus_product_unique", {
    unique: "product_id",
  });
  pgm.addConstraint("catalog_skus", "catalog_skus_variant_unique", {
    unique: "variant_id",
  });
  pgm.sql(`
    INSERT INTO catalog_skus(sku,variant_id) SELECT sku,id FROM product_variants;
    CREATE FUNCTION sync_catalog_sku() RETURNS trigger AS $$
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
    CREATE TRIGGER catalog_products_sku_registry_trigger AFTER INSERT OR UPDATE OF simple_sku ON catalog_products
      FOR EACH ROW EXECUTE FUNCTION sync_catalog_sku();
    CREATE TRIGGER product_variants_sku_registry_trigger AFTER INSERT OR UPDATE OF sku ON product_variants
      FOR EACH ROW EXECUTE FUNCTION sync_catalog_sku();
    DROP TRIGGER product_variant_sku_history_trigger ON product_variants;
    DROP FUNCTION prevent_variant_sku_history_change();
  `);

  pgm.createTable("simple_inventory_levels", {
    product_id: {
      type: "uuid",
      primaryKey: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    on_hand_quantity: { type: "integer", notNull: true, default: 0 },
    reserved_quantity: { type: "integer", notNull: true, default: 0 },
    updated_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    updated_by_user_id: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    version: { type: "integer", notNull: true, default: 1 },
    last_history_id: { type: "uuid" },
  });
  pgm.addColumns("simple_inventory_levels", {
    available_quantity: {
      type: "integer",
      expressionGenerated: "on_hand_quantity-reserved_quantity",
    },
  });
  pgm.addConstraint(
    "simple_inventory_levels",
    "simple_inventory_quantities_check",
    {
      check:
        "on_hand_quantity>=0 AND reserved_quantity>=0 AND reserved_quantity<=on_hand_quantity",
    }
  );
  pgm.addConstraint(
    "simple_inventory_levels",
    "simple_inventory_version_check",
    {
      check: "version>=1",
    }
  );
  pgm.addConstraint(
    "simple_inventory_levels",
    "simple_inventory_initial_history_check",
    {
      check:
        "last_history_id IS NOT NULL OR (on_hand_quantity=0 AND reserved_quantity=0)",
    }
  );

  pgm.sql(`
    DROP TRIGGER inventory_history_immutable_trigger ON inventory_history;
    DROP TRIGGER inventory_history_snapshot_trigger ON inventory_history;
    DROP FUNCTION populate_inventory_history_snapshot();
    ALTER TABLE inventory_history ALTER COLUMN variant_id_snapshot DROP NOT NULL;
    ALTER TABLE inventory_history ADD COLUMN product_id uuid REFERENCES catalog_products(id) ON DELETE SET NULL ON UPDATE RESTRICT;
    ALTER TABLE inventory_history ADD COLUMN sellable_kind_snapshot varchar(20);
    UPDATE inventory_history SET sellable_kind_snapshot='variant';
    ALTER TABLE inventory_history ALTER COLUMN sellable_kind_snapshot SET NOT NULL;
    ALTER TABLE inventory_history ADD CONSTRAINT inventory_history_live_owner_check
      CHECK (variant_id IS NULL OR product_id IS NULL);
    ALTER TABLE inventory_history ADD CONSTRAINT inventory_history_sellable_kind_check
      CHECK ((sellable_kind_snapshot='variant' AND variant_id_snapshot IS NOT NULL) OR
             (sellable_kind_snapshot='simple' AND variant_id_snapshot IS NULL));
    CREATE UNIQUE INDEX inventory_history_product_id_id_unique ON inventory_history(product_id,id);
    CREATE INDEX inventory_history_simple_product_cursor_index
      ON inventory_history(product_id_snapshot,occurred_at,id) WHERE sellable_kind_snapshot='simple';
    ALTER TABLE simple_inventory_levels ADD CONSTRAINT simple_inventory_last_history_fk
      FOREIGN KEY(product_id,last_history_id) REFERENCES inventory_history(product_id,id)
      ON DELETE RESTRICT ON UPDATE RESTRICT;
    ALTER TABLE inventory_history DROP CONSTRAINT inventory_history_source_check;
    ALTER TABLE inventory_history ADD CONSTRAINT inventory_history_source_check CHECK(source IN (${INVENTORY_SOURCES}));
    ALTER TABLE inventory_history DROP CONSTRAINT inventory_history_catalog_deletion_check;
    ALTER TABLE inventory_history ADD CONSTRAINT inventory_history_catalog_deletion_check CHECK(
      source<>'catalog_deletion' OR (
        on_hand_before>0 AND on_hand_change=-on_hand_before AND on_hand_after=0 AND
        reserved_before=0 AND reserved_change=0 AND reserved_after=0 AND
        reason='catalog_deletion' AND actor_user_id IS NOT NULL AND
        ((sellable_kind_snapshot='variant' AND source_reference_type='catalog_variant' AND source_reference_id=variant_id_snapshot::text) OR
         (sellable_kind_snapshot='simple' AND source_reference_type='catalog_product' AND source_reference_id=product_id_snapshot::text))
      )
    );
    ALTER TABLE inventory_history ADD CONSTRAINT inventory_history_mode_transfer_check CHECK(
      source<>'catalog_mode_transfer' OR (
        reason='catalog_mode_transfer' AND actor_user_id IS NOT NULL AND
        source_reference_type='catalog_mode_transfer' AND source_reference_id IS NOT NULL AND
        reserved_before=0 AND reserved_change=0 AND reserved_after=0 AND on_hand_change<>0
      )
    );

    CREATE FUNCTION populate_inventory_history_snapshot() RETURNS trigger AS $$
    DECLARE product_uuid uuid; product_name_value varchar(200); sku_value varchar(64);
    DECLARE delete_scope text:=current_setting('cosmic_beauty.catalog_delete_scope',true);
    BEGIN
      IF (NEW.variant_id IS NULL)=(NEW.product_id IS NULL) THEN
        RAISE EXCEPTION 'New inventory history requires exactly one live sellable owner' USING ERRCODE='23514';
      END IF;
      IF NEW.variant_id IS NOT NULL THEN
        SELECT variant.product_id,product.name,variant.sku INTO product_uuid,product_name_value,sku_value
        FROM product_variants variant JOIN catalog_products product ON product.id=variant.product_id
        WHERE variant.id=NEW.variant_id;
        NEW.sellable_kind_snapshot:='variant'; NEW.variant_id_snapshot:=NEW.variant_id;
      ELSE
        SELECT product.id,product.name,product.simple_sku INTO product_uuid,product_name_value,sku_value
        FROM catalog_products product WHERE product.id=NEW.product_id AND product.sellable_mode='simple';
        NEW.sellable_kind_snapshot:='simple'; NEW.variant_id_snapshot:=NULL;
      END IF;
      IF NOT FOUND OR sku_value IS NULL THEN
        RAISE EXCEPTION 'Inventory history sellable owner does not exist' USING ERRCODE='23514';
      END IF;
      IF (NEW.product_id_snapshot IS NOT NULL AND NEW.product_id_snapshot<>product_uuid) OR
         (NEW.product_name_snapshot IS NOT NULL AND NEW.product_name_snapshot<>product_name_value) OR
         (NEW.sku_snapshot IS NOT NULL AND NEW.sku_snapshot<>sku_value) THEN
        RAISE EXCEPTION 'Inventory history snapshot does not match its live sellable owner' USING ERRCODE='23514';
      END IF;
      NEW.product_id_snapshot:=product_uuid; NEW.product_name_snapshot:=product_name_value; NEW.sku_snapshot:=sku_value;
      IF NEW.source='catalog_deletion' AND (
        delete_scope NOT IN ('variant','product') OR NEW.on_hand_before<=0 OR NEW.on_hand_change<>-NEW.on_hand_before OR
        NEW.on_hand_after<>0 OR NEW.reserved_before<>0 OR NEW.reserved_change<>0 OR NEW.reserved_after<>0 OR
        NEW.reason IS DISTINCT FROM 'catalog_deletion' OR NEW.actor_user_id IS NULL OR
        (NEW.variant_id IS NOT NULL AND (NEW.source_reference_type IS DISTINCT FROM 'catalog_variant' OR NEW.source_reference_id IS DISTINCT FROM NEW.variant_id::text)) OR
        (NEW.product_id IS NOT NULL AND (NEW.source_reference_type IS DISTINCT FROM 'catalog_product' OR NEW.source_reference_id IS DISTINCT FROM NEW.product_id::text))
      ) THEN RAISE EXCEPTION 'Catalog-deletion inventory movement is invalid' USING ERRCODE='23514'; END IF;
      IF NEW.source='catalog_mode_transfer' AND (
        delete_scope<>'mode_conversion' OR NEW.reason IS DISTINCT FROM 'catalog_mode_transfer' OR
        NEW.actor_user_id IS NULL OR NEW.source_reference_type IS DISTINCT FROM 'catalog_mode_transfer' OR
        NEW.source_reference_id IS NULL OR NEW.reserved_before<>0 OR NEW.reserved_change<>0 OR NEW.reserved_after<>0 OR NEW.on_hand_change=0
      ) THEN RAISE EXCEPTION 'Catalog mode transfer movement is invalid' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_history_snapshot_trigger BEFORE INSERT ON inventory_history
      FOR EACH ROW EXECUTE FUNCTION populate_inventory_history_snapshot();

    CREATE OR REPLACE FUNCTION prevent_inventory_history_changes() RETURNS trigger AS $$
    DECLARE restored inventory_history%ROWTYPE;
    BEGIN
      IF TG_OP='UPDATE' AND current_setting('cosmic_beauty.catalog_delete_scope',true) IN ('variant','product') THEN
        restored:=NEW; restored.variant_id:=OLD.variant_id; restored.product_id:=OLD.product_id;
        IF restored IS NOT DISTINCT FROM OLD AND
           ((OLD.variant_id IS NOT NULL AND NEW.variant_id IS NULL) OR (OLD.product_id IS NOT NULL AND NEW.product_id IS NULL)) THEN
          RETURN NEW;
        END IF;
      END IF;
      RAISE EXCEPTION 'Inventory history is immutable' USING ERRCODE='23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_history_immutable_trigger BEFORE UPDATE OR DELETE ON inventory_history
      FOR EACH ROW EXECUTE FUNCTION prevent_inventory_history_changes();

    CREATE FUNCTION enforce_simple_inventory_history_link() RETURNS trigger AS $$
    DECLARE movement inventory_history%ROWTYPE; quantity_changed boolean;
    BEGIN
      IF TG_OP='INSERT' AND NEW.last_history_id IS NULL THEN
        IF NEW.on_hand_quantity<>0 OR NEW.reserved_quantity<>0 THEN RAISE EXCEPTION 'Nonzero inventory requires matching history' USING ERRCODE='23514'; END IF;
        RETURN NEW;
      END IF;
      IF TG_OP='UPDATE' THEN
        quantity_changed:=NEW.on_hand_quantity IS DISTINCT FROM OLD.on_hand_quantity OR NEW.reserved_quantity IS DISTINCT FROM OLD.reserved_quantity;
        IF NOT quantity_changed THEN
          IF NEW.last_history_id IS DISTINCT FROM OLD.last_history_id OR NEW.version IS DISTINCT FROM OLD.version THEN
            RAISE EXCEPTION 'Inventory history/version cannot change without quantities' USING ERRCODE='23514';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.last_history_id IS NULL OR NEW.last_history_id IS NOT DISTINCT FROM OLD.last_history_id OR NEW.version<>OLD.version+1 THEN
          RAISE EXCEPTION 'Inventory quantity updates require new matching history and one version increment' USING ERRCODE='23514';
        END IF;
      END IF;
      SELECT * INTO movement FROM inventory_history WHERE id=NEW.last_history_id AND product_id=NEW.product_id;
      IF NOT FOUND OR movement.on_hand_after<>NEW.on_hand_quantity OR movement.reserved_after<>NEW.reserved_quantity OR
         movement.available_after<>NEW.on_hand_quantity-NEW.reserved_quantity OR
         (TG_OP='UPDATE' AND (movement.on_hand_before<>OLD.on_hand_quantity OR movement.reserved_before<>OLD.reserved_quantity)) THEN
        RAISE EXCEPTION 'Simple inventory update does not match its history snapshot' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER simple_inventory_history_link_trigger BEFORE INSERT OR UPDATE ON simple_inventory_levels
      FOR EACH ROW EXECUTE FUNCTION enforce_simple_inventory_history_link();
    CREATE FUNCTION prevent_simple_inventory_delete() RETURNS trigger AS $$
    BEGIN
      IF current_setting('cosmic_beauty.catalog_delete_scope',true) NOT IN ('product','mode_conversion') OR
         OLD.on_hand_quantity<>0 OR OLD.reserved_quantity<>0 THEN
        RAISE EXCEPTION 'Simple inventory must be empty before removal' USING ERRCODE='23514';
      END IF;
      RETURN OLD;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER simple_inventory_delete_trigger BEFORE DELETE ON simple_inventory_levels
      FOR EACH ROW EXECUTE FUNCTION prevent_simple_inventory_delete();
    INSERT INTO simple_inventory_levels(product_id,updated_by_user_id)
      SELECT id,updated_by_user_id FROM catalog_products WHERE sellable_mode='simple';
  `);

  pgm.sql(VARIANT_INTEGRITY);
  pgm.sql(`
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

    CREATE OR REPLACE FUNCTION prevent_retained_catalog_delete() RETURNS trigger AS $$
    DECLARE delete_scope text:=current_setting('cosmic_beauty.catalog_delete_scope',true); owner_product_id uuid; owner_status text; active_variant_delete_allowed boolean:=false;
    BEGIN
      IF TG_TABLE_NAME='product_variants' THEN
        owner_product_id:=OLD.product_id; SELECT status INTO owner_status FROM catalog_products WHERE id=owner_product_id;
        active_variant_delete_allowed:=delete_scope='variant' AND owner_status='active' AND NOT OLD.is_active;
        IF NOT ((delete_scope='product' AND owner_status IN ('draft','archived')) OR
                (delete_scope='variant' AND (owner_status IN ('draft','archived') OR active_variant_delete_allowed))) THEN
          RAISE EXCEPTION 'This catalog record must be archived before deletion' USING ERRCODE='23514';
        END IF;
      ELSIF TG_TABLE_NAME='product_option_types' THEN
        owner_product_id:=OLD.product_id;
        IF delete_scope NOT IN ('product','option_type') OR (delete_scope='option_type' AND OLD.is_active) THEN
          RAISE EXCEPTION 'This option type must be archived before deletion' USING ERRCODE='23514';
        END IF;
      ELSIF TG_TABLE_NAME='product_option_values' THEN
        SELECT product_id INTO owner_product_id FROM product_option_types WHERE id=OLD.option_type_id;
        IF delete_scope NOT IN ('product','option_type','option_value') OR (delete_scope='option_value' AND OLD.is_active) THEN
          RAISE EXCEPTION 'This option value must be archived before deletion' USING ERRCODE='23514';
        END IF;
      ELSIF TG_TABLE_NAME='product_images' THEN owner_product_id:=OLD.product_id;
        IF delete_scope<>'product' THEN RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE='23514'; END IF;
      ELSIF TG_TABLE_NAME='catalog_products' THEN
        IF delete_scope<>'product' OR OLD.status NOT IN ('draft','archived') OR
           EXISTS(SELECT 1 FROM product_slug_history WHERE product_id=OLD.id) OR
           EXISTS(SELECT 1 FROM product_complete_look WHERE product_id=OLD.id OR related_product_id=OLD.id) OR
           EXISTS(SELECT 1 FROM product_variants WHERE product_id=OLD.id) OR EXISTS(SELECT 1 FROM product_option_types WHERE product_id=OLD.id) OR
           EXISTS(SELECT 1 FROM product_images WHERE product_id=OLD.id) OR EXISTS(SELECT 1 FROM product_quick_facts WHERE product_id=OLD.id) OR
           EXISTS(SELECT 1 FROM simple_inventory_levels WHERE product_id=OLD.id) THEN
          RAISE EXCEPTION 'This product still has live catalog dependencies or must be archived' USING ERRCODE='23514';
        END IF; RETURN OLD;
      END IF;
      IF owner_product_id IS NULL OR NOT EXISTS(SELECT 1 FROM catalog_products WHERE id=owner_product_id AND
        (status IN ('draft','archived') OR active_variant_delete_allowed OR delete_scope IN ('option_type','option_value'))) THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE='23514';
      END IF;
      RETURN OLD;
    END;
    $$ LANGUAGE plpgsql;
  `);
}

export async function down(pgm) {
  pgm.sql(PRE_011_VARIANT_INTEGRITY);
  pgm.sql(PRE_011_ACTIVATION);
  pgm.sql(PRE_011_RETAINED_DELETE);
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM inventory_history WHERE sellable_kind_snapshot='simple' OR source='catalog_mode_transfer') OR
         EXISTS(SELECT 1 FROM catalog_products WHERE simple_sku IS NOT NULL OR simple_sale_price_cents IS NOT NULL OR simple_low_stock_threshold IS NOT NULL) OR
         EXISTS(SELECT 1 FROM simple_inventory_levels WHERE on_hand_quantity<>0 OR reserved_quantity<>0 OR last_history_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Migration 011 rollback would lose or misrepresent Simple-product inventory history' USING ERRCODE='23514';
      END IF;
    END $$;
    DROP TRIGGER simple_inventory_delete_trigger ON simple_inventory_levels;
    DROP FUNCTION prevent_simple_inventory_delete();
    DROP TRIGGER simple_inventory_history_link_trigger ON simple_inventory_levels;
    DROP FUNCTION enforce_simple_inventory_history_link();
    ALTER TABLE simple_inventory_levels DROP CONSTRAINT simple_inventory_last_history_fk;
    DROP INDEX inventory_history_simple_product_cursor_index;
    DROP INDEX inventory_history_product_id_id_unique;
    DROP TRIGGER inventory_history_immutable_trigger ON inventory_history;
    DROP TRIGGER inventory_history_snapshot_trigger ON inventory_history;
    DROP FUNCTION populate_inventory_history_snapshot();
    ALTER TABLE inventory_history DROP CONSTRAINT inventory_history_mode_transfer_check;
    ALTER TABLE inventory_history DROP CONSTRAINT inventory_history_catalog_deletion_check;
    ALTER TABLE inventory_history DROP CONSTRAINT inventory_history_source_check;
    ALTER TABLE inventory_history DROP CONSTRAINT inventory_history_sellable_kind_check;
    ALTER TABLE inventory_history DROP CONSTRAINT inventory_history_live_owner_check;
    ALTER TABLE inventory_history DROP COLUMN sellable_kind_snapshot;
    ALTER TABLE inventory_history DROP COLUMN product_id;
    ALTER TABLE inventory_history ALTER COLUMN variant_id_snapshot SET NOT NULL;
    ALTER TABLE inventory_history ADD CONSTRAINT inventory_history_source_check CHECK(source IN
      ('manual_adjustment','reservation','reservation_release','dispatch','failed_delivery_return','refund_return','catalog_deletion'));
    ALTER TABLE inventory_history ADD CONSTRAINT inventory_history_catalog_deletion_check CHECK(
      source<>'catalog_deletion' OR (on_hand_before>0 AND on_hand_change=-on_hand_before AND on_hand_after=0 AND reserved_before=0 AND
      reserved_change=0 AND reserved_after=0 AND reason='catalog_deletion' AND actor_user_id IS NOT NULL AND
      source_reference_type='catalog_variant' AND source_reference_id=variant_id_snapshot::text));
    CREATE FUNCTION populate_inventory_history_snapshot() RETURNS trigger AS $$
    DECLARE product_uuid uuid; product_name_value varchar(200); sku_value varchar(64); delete_scope text:=current_setting('cosmic_beauty.catalog_delete_scope',true);
    BEGIN
      IF NEW.variant_id IS NULL THEN RAISE EXCEPTION 'New inventory history requires a live variant' USING ERRCODE='23514'; END IF;
      SELECT variant.product_id,product.name,variant.sku INTO product_uuid,product_name_value,sku_value FROM product_variants variant
      JOIN catalog_products product ON product.id=variant.product_id WHERE variant.id=NEW.variant_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Inventory history variant does not exist' USING ERRCODE='23514'; END IF;
      IF (NEW.product_id_snapshot IS NOT NULL AND NEW.product_id_snapshot<>product_uuid) OR
         (NEW.variant_id_snapshot IS NOT NULL AND NEW.variant_id_snapshot<>NEW.variant_id) OR
         (NEW.product_name_snapshot IS NOT NULL AND NEW.product_name_snapshot<>product_name_value) OR
         (NEW.sku_snapshot IS NOT NULL AND NEW.sku_snapshot<>sku_value) THEN
        RAISE EXCEPTION 'Inventory history snapshot does not match its live variant' USING ERRCODE='23514';
      END IF;
      NEW.product_id_snapshot:=product_uuid; NEW.variant_id_snapshot:=NEW.variant_id; NEW.product_name_snapshot:=product_name_value; NEW.sku_snapshot:=sku_value;
      IF NEW.source='catalog_deletion' AND (delete_scope NOT IN ('variant','product') OR NEW.on_hand_before<=0 OR
         NEW.on_hand_change<>-NEW.on_hand_before OR NEW.on_hand_after<>0 OR NEW.reserved_before<>0 OR NEW.reserved_change<>0 OR
         NEW.reserved_after<>0 OR NEW.reason IS DISTINCT FROM 'catalog_deletion' OR NEW.actor_user_id IS NULL OR
         NEW.source_reference_type IS DISTINCT FROM 'catalog_variant' OR NEW.source_reference_id IS DISTINCT FROM NEW.variant_id::text) THEN
        RAISE EXCEPTION 'Catalog-deletion inventory movement is invalid' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_history_snapshot_trigger BEFORE INSERT ON inventory_history FOR EACH ROW EXECUTE FUNCTION populate_inventory_history_snapshot();
    CREATE OR REPLACE FUNCTION prevent_inventory_history_changes() RETURNS trigger AS $$
    DECLARE restored inventory_history%ROWTYPE;
    BEGIN
      IF TG_OP='UPDATE' AND current_setting('cosmic_beauty.catalog_delete_scope',true) IN ('variant','product') AND OLD.variant_id IS NOT NULL AND NEW.variant_id IS NULL THEN
        restored:=NEW; restored.variant_id:=OLD.variant_id; IF restored IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
      END IF;
      RAISE EXCEPTION 'Inventory history is immutable' USING ERRCODE='23514';
    END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_history_immutable_trigger BEFORE UPDATE OR DELETE ON inventory_history FOR EACH ROW EXECUTE FUNCTION prevent_inventory_history_changes();
    CREATE FUNCTION prevent_variant_sku_history_change() RETURNS trigger AS $$
    BEGIN IF NEW.sku IS DISTINCT FROM OLD.sku AND EXISTS(SELECT 1 FROM inventory_history WHERE variant_id=OLD.id) THEN
      RAISE EXCEPTION 'A SKU with inventory history cannot be changed' USING ERRCODE='23514'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_variant_sku_history_trigger BEFORE UPDATE OF sku ON product_variants FOR EACH ROW EXECUTE FUNCTION prevent_variant_sku_history_change();
    DROP TRIGGER product_variants_sku_registry_trigger ON product_variants;
    DROP TRIGGER catalog_products_sku_registry_trigger ON catalog_products;
    DROP FUNCTION sync_catalog_sku();
  `);
  pgm.dropTable("catalog_skus");
  pgm.dropTable("simple_inventory_levels");
  pgm.dropConstraint("catalog_products", "catalog_products_mode_fields_check");
  pgm.dropConstraint(
    "catalog_products",
    "catalog_products_simple_threshold_check"
  );
  pgm.dropConstraint("catalog_products", "catalog_products_simple_price_check");
  pgm.dropConstraint("catalog_products", "catalog_products_simple_sku_check");
  pgm.dropConstraint(
    "catalog_products",
    "catalog_products_sellable_mode_check"
  );
  pgm.dropColumns("catalog_products", [
    "sellable_mode",
    "simple_sku",
    "simple_sale_price_cents",
    "simple_low_stock_threshold",
  ]);
}
