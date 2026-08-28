const ORIGINAL_RETAINED_DELETE_FUNCTION = `
  CREATE OR REPLACE FUNCTION prevent_retained_catalog_delete() RETURNS trigger AS $$
  DECLARE delete_scope text := current_setting('cosmic_beauty.catalog_delete_scope', true);
  DECLARE owner_product_id uuid;
  BEGIN
    IF TG_TABLE_NAME = 'product_variants' THEN
      owner_product_id := OLD.product_id;
      IF delete_scope NOT IN ('variant', 'product')
         OR EXISTS (SELECT 1 FROM inventory_history WHERE variant_id = OLD.id) THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'product_option_types' THEN
      owner_product_id := OLD.product_id;
      IF delete_scope <> 'product' THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'product_option_values' THEN
      SELECT product_id INTO owner_product_id FROM product_option_types WHERE id = OLD.option_type_id;
      IF delete_scope <> 'product' THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'product_images' THEN
      owner_product_id := OLD.product_id;
      IF delete_scope <> 'product' THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'catalog_products' THEN
      IF delete_scope <> 'product'
         OR OLD.status <> 'draft'
         OR OLD.first_published_at IS NOT NULL
         OR OLD.activated_at IS NOT NULL
         OR OLD.activated_by_user_id IS NOT NULL
         OR OLD.restored_at IS NOT NULL
         OR OLD.restored_by_user_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM product_slug_history WHERE product_id = OLD.id)
         OR EXISTS (SELECT 1 FROM product_complete_look WHERE related_product_id = OLD.id)
         OR EXISTS (SELECT 1 FROM product_variants WHERE product_id = OLD.id)
         OR EXISTS (SELECT 1 FROM product_option_types WHERE product_id = OLD.id)
         OR EXISTS (SELECT 1 FROM product_images WHERE product_id = OLD.id)
         OR EXISTS (SELECT 1 FROM product_quick_facts WHERE product_id = OLD.id)
         OR EXISTS (SELECT 1 FROM product_complete_look WHERE product_id = OLD.id) THEN
        RAISE EXCEPTION 'This product has protected history or dependencies and must be archived' USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    END IF;

    IF owner_product_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM catalog_products
       WHERE id = owner_product_id
         AND status = 'draft'
         AND (delete_scope = 'variant' OR (
           first_published_at IS NULL
           AND activated_at IS NULL
           AND activated_by_user_id IS NULL
           AND restored_at IS NULL
           AND restored_by_user_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM product_slug_history WHERE product_id = owner_product_id)
         ))
    ) THEN
      RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END;
  $$ LANGUAGE plpgsql;
`;

const CORRECTED_RETAINED_DELETE_FUNCTION = `
  CREATE OR REPLACE FUNCTION prevent_retained_catalog_delete() RETURNS trigger AS $$
  DECLARE delete_scope text := current_setting('cosmic_beauty.catalog_delete_scope', true);
  DECLARE owner_product_id uuid;
  DECLARE owner_status text;
  DECLARE active_variant_delete_allowed boolean := false;
  BEGIN
    IF TG_TABLE_NAME = 'product_variants' THEN
      owner_product_id := OLD.product_id;
      SELECT status INTO owner_status FROM catalog_products WHERE id=owner_product_id;
      active_variant_delete_allowed := delete_scope='variant'
        AND owner_status='active' AND NOT OLD.is_active;
      IF NOT (
        (delete_scope = 'product' AND owner_status IN ('draft','archived')) OR
        (delete_scope = 'variant' AND (
          owner_status IN ('draft','archived') OR
          (owner_status = 'active' AND NOT OLD.is_active)
        ))
      ) THEN
        RAISE EXCEPTION 'This catalog record must be archived before deletion' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'product_option_types' THEN
      owner_product_id := OLD.product_id;
      IF delete_scope <> 'product' THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'product_option_values' THEN
      SELECT product_id INTO owner_product_id FROM product_option_types WHERE id=OLD.option_type_id;
      IF delete_scope <> 'product' THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'product_images' THEN
      owner_product_id := OLD.product_id;
      IF delete_scope <> 'product' THEN
        RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
      END IF;
    ELSIF TG_TABLE_NAME = 'catalog_products' THEN
      IF delete_scope <> 'product'
         OR OLD.status NOT IN ('draft','archived')
         OR EXISTS (SELECT 1 FROM product_slug_history WHERE product_id=OLD.id)
         OR EXISTS (SELECT 1 FROM product_complete_look WHERE product_id=OLD.id OR related_product_id=OLD.id)
         OR EXISTS (SELECT 1 FROM product_variants WHERE product_id=OLD.id)
         OR EXISTS (SELECT 1 FROM product_option_types WHERE product_id=OLD.id)
         OR EXISTS (SELECT 1 FROM product_images WHERE product_id=OLD.id)
         OR EXISTS (SELECT 1 FROM product_quick_facts WHERE product_id=OLD.id) THEN
        RAISE EXCEPTION 'This product still has live catalog dependencies or must be archived' USING ERRCODE = '23514';
      END IF;
      RETURN OLD;
    END IF;

    IF owner_product_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM catalog_products
       WHERE id=owner_product_id AND (
         status IN ('draft','archived') OR
         active_variant_delete_allowed
       )
    ) THEN
      RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END;
  $$ LANGUAGE plpgsql;
`;

const ORIGINAL_INVENTORY_DELETE_FUNCTION = `
  CREATE OR REPLACE FUNCTION prevent_inventory_level_delete() RETURNS trigger AS $$
  DECLARE delete_scope text := current_setting('cosmic_beauty.catalog_delete_scope', true);
  BEGIN
    IF delete_scope NOT IN ('variant', 'product')
       OR OLD.on_hand_quantity <> 0
       OR OLD.reserved_quantity <> 0
       OR OLD.last_history_id IS NOT NULL
       OR EXISTS (SELECT 1 FROM inventory_history WHERE variant_id = OLD.variant_id)
       OR NOT EXISTS (
         SELECT 1 FROM product_variants variant
         JOIN catalog_products product ON product.id = variant.product_id
          WHERE variant.id = OLD.variant_id
            AND product.status = 'draft'
            AND (delete_scope = 'variant' OR (
              product.first_published_at IS NULL
              AND product.activated_at IS NULL
              AND product.restored_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM product_slug_history WHERE product_id = product.id)
            ))
       ) THEN
      RAISE EXCEPTION 'Inventory history or quantities require this variant to be archived' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END;
  $$ LANGUAGE plpgsql;
`;

const CORRECTED_INVENTORY_DELETE_FUNCTION = `
  CREATE OR REPLACE FUNCTION prevent_inventory_level_delete() RETURNS trigger AS $$
  DECLARE delete_scope text := current_setting('cosmic_beauty.catalog_delete_scope', true);
  BEGIN
    IF OLD.on_hand_quantity <> 0 OR OLD.reserved_quantity <> 0 OR NOT EXISTS (
      SELECT 1 FROM product_variants variant
      JOIN catalog_products product ON product.id=variant.product_id
       WHERE variant.id=OLD.variant_id AND (
         (delete_scope = 'product' AND product.status IN ('draft','archived')) OR
         (delete_scope = 'variant' AND (
           product.status IN ('draft','archived') OR
           (product.status = 'active' AND NOT variant.is_active)
         ))
       )
    ) THEN
      RAISE EXCEPTION 'Reserved or nonzero inventory cannot be removed' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END;
  $$ LANGUAGE plpgsql;
`;

const imageProtectionFunction = (mode) => `
  CREATE OR REPLACE FUNCTION protect_product_image() RETURNS trigger AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      ${
        mode === "corrected"
          ? `IF current_setting('cosmic_beauty.catalog_delete_scope', true) = 'product'
               AND EXISTS (
                 SELECT 1 FROM catalog_products
                  WHERE id=OLD.product_id AND status IN ('draft','archived')
               ) THEN
             RETURN OLD;
           END IF;`
          : `IF current_setting('cosmic_beauty.catalog_delete_scope', true) = 'product'
               AND EXISTS (
                 SELECT 1 FROM catalog_products
                  WHERE id = OLD.product_id AND status = 'draft'
                    AND first_published_at IS NULL AND activated_at IS NULL
                    AND restored_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM product_slug_history WHERE product_id = OLD.product_id)
               ) THEN
             RETURN OLD;
           END IF;`
      }
      RAISE EXCEPTION 'Product image metadata is retained' USING ERRCODE = '23514';
    END IF;
    IF OLD.product_id IS DISTINCT FROM NEW.product_id THEN
      RAISE EXCEPTION 'A product image cannot move between products' USING ERRCODE = '23514';
    END IF;
    IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM product_variants WHERE gallery_image_id=OLD.id) THEN
        RAISE EXCEPTION 'An image assigned to a variant cannot be archived' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT 1 FROM catalog_products WHERE id=OLD.product_id AND status='active')
         AND NOT EXISTS (SELECT 1 FROM product_images WHERE product_id=OLD.product_id AND id<>OLD.id AND archived_at IS NULL) THEN
        RAISE EXCEPTION 'The final image of an Active product cannot be archived' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL
       AND (OLD.purged_at IS NOT NULL OR OLD.purge_after <= clock_timestamp()) THEN
      RAISE EXCEPTION 'An image cannot be restored after its retention window' USING ERRCODE = '23514';
    END IF;
    IF OLD.restored_at IS DISTINCT FROM NEW.restored_at
       AND NOT (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL
                AND NEW.restored_at IS NOT NULL AND NEW.restored_by_user_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Image restoration metadata may change only during restore' USING ERRCODE = '23514';
    END IF;
    IF NEW.purged_at IS NOT NULL AND OLD.purged_at IS NULL
       AND (OLD.purge_after IS NULL OR clock_timestamp() < OLD.purge_after) THEN
      RAISE EXCEPTION 'Archived image bytes must be retained for thirty days' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;
`;

const slugHistoryProtectionFunction = (allowProductDelete) => `
  CREATE OR REPLACE FUNCTION protect_product_slug_history() RETURNS trigger AS $$
  BEGIN
    ${
      allowProductDelete
        ? `IF TG_OP='DELETE'
             AND current_setting('cosmic_beauty.catalog_delete_scope', true)='product'
             AND EXISTS (
               SELECT 1 FROM catalog_products
                WHERE id=OLD.product_id AND status IN ('draft','archived')
             ) THEN
           RETURN OLD;
         END IF;`
        : ""
    }
    RAISE EXCEPTION 'Product slug history is immutable' USING ERRCODE='23514';
  END;
  $$ LANGUAGE plpgsql;
`;

const SNAPSHOT_FUNCTIONS = `
  CREATE FUNCTION populate_inventory_history_snapshot() RETURNS trigger AS $$
  DECLARE product_uuid uuid;
  DECLARE product_name_value varchar(200);
  DECLARE sku_value varchar(64);
  DECLARE delete_scope text := current_setting('cosmic_beauty.catalog_delete_scope', true);
  BEGIN
    IF NEW.variant_id IS NULL THEN
      RAISE EXCEPTION 'New inventory history requires a live variant' USING ERRCODE = '23514';
    END IF;
    SELECT variant.product_id,product.name,variant.sku
      INTO product_uuid,product_name_value,sku_value
      FROM product_variants variant
      JOIN catalog_products product ON product.id=variant.product_id
     WHERE variant.id=NEW.variant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Inventory history variant does not exist' USING ERRCODE = '23514';
    END IF;
    IF (NEW.product_id_snapshot IS NOT NULL AND NEW.product_id_snapshot<>product_uuid)
       OR (NEW.variant_id_snapshot IS NOT NULL AND NEW.variant_id_snapshot<>NEW.variant_id)
       OR (NEW.product_name_snapshot IS NOT NULL AND NEW.product_name_snapshot<>product_name_value)
       OR (NEW.sku_snapshot IS NOT NULL AND NEW.sku_snapshot<>sku_value) THEN
      RAISE EXCEPTION 'Inventory history snapshot does not match its live variant' USING ERRCODE = '23514';
    END IF;
    NEW.product_id_snapshot := product_uuid;
    NEW.variant_id_snapshot := NEW.variant_id;
    NEW.product_name_snapshot := product_name_value;
    NEW.sku_snapshot := sku_value;
    IF NEW.source='catalog_deletion' AND (
      delete_scope NOT IN ('variant','product')
      OR NEW.on_hand_before<=0 OR NEW.on_hand_change<>-NEW.on_hand_before OR NEW.on_hand_after<>0
      OR NEW.reserved_before<>0 OR NEW.reserved_change<>0 OR NEW.reserved_after<>0
      OR NEW.reason IS DISTINCT FROM 'catalog_deletion' OR NEW.actor_user_id IS NULL
      OR NEW.source_reference_type IS DISTINCT FROM 'catalog_variant'
      OR NEW.source_reference_id IS DISTINCT FROM NEW.variant_id::text
    ) THEN
      RAISE EXCEPTION 'Catalog-deletion inventory movement is invalid' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;

  CREATE TRIGGER inventory_history_snapshot_trigger
    BEFORE INSERT ON inventory_history
    FOR EACH ROW EXECUTE FUNCTION populate_inventory_history_snapshot();

  CREATE OR REPLACE FUNCTION prevent_inventory_history_changes() RETURNS trigger AS $$
  DECLARE restored inventory_history%ROWTYPE;
  BEGIN
    IF TG_OP='UPDATE'
       AND current_setting('cosmic_beauty.catalog_delete_scope', true) IN ('variant','product')
       AND OLD.variant_id IS NOT NULL AND NEW.variant_id IS NULL THEN
      restored := NEW;
      restored.variant_id := OLD.variant_id;
      IF restored IS NOT DISTINCT FROM OLD THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'Inventory history is immutable' USING ERRCODE = '23514';
  END;
  $$ LANGUAGE plpgsql;
`;

export async function up(pgm) {
  pgm.sql(
    "DROP TRIGGER inventory_history_immutable_trigger ON inventory_history"
  );
  pgm.addColumns("inventory_history", {
    product_id_snapshot: { type: "uuid" },
    variant_id_snapshot: { type: "uuid" },
    product_name_snapshot: { type: "varchar(200)" },
    sku_snapshot: { type: "varchar(64)" },
  });
  pgm.sql(`
    UPDATE inventory_history history SET
      product_id_snapshot=variant.product_id,
      variant_id_snapshot=variant.id,
      product_name_snapshot=product.name,
      sku_snapshot=variant.sku
    FROM product_variants variant
    JOIN catalog_products product ON product.id=variant.product_id
    WHERE history.variant_id=variant.id;
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM inventory_history
         WHERE product_id_snapshot IS NULL OR variant_id_snapshot IS NULL
            OR product_name_snapshot IS NULL OR sku_snapshot IS NULL
      ) THEN
        RAISE EXCEPTION 'Inventory history snapshot backfill was incomplete' USING ERRCODE='23514';
      END IF;
    END;
    $$;
    ALTER TABLE inventory_history
      ALTER COLUMN product_id_snapshot SET NOT NULL,
      ALTER COLUMN variant_id_snapshot SET NOT NULL,
      ALTER COLUMN product_name_snapshot SET NOT NULL,
      ALTER COLUMN sku_snapshot SET NOT NULL;
  `);
  pgm.addConstraint(
    "inventory_history",
    "inventory_history_snapshot_text_check",
    {
      check:
        "product_name_snapshot=btrim(product_name_snapshot) AND length(product_name_snapshot)>0 AND " +
        "sku_snapshot=btrim(sku_snapshot) AND length(sku_snapshot)>0",
    }
  );
  pgm.createIndex(
    "inventory_history",
    ["variant_id_snapshot", "occurred_at", "id"],
    { name: "inventory_history_snapshot_variant_cursor_index" }
  );
  pgm.createIndex("inventory_history", "product_id_snapshot");
  pgm.dropConstraint("inventory_history", "inventory_history_variant_id_fkey");
  pgm.alterColumn("inventory_history", "variant_id", { notNull: false });
  pgm.addConstraint("inventory_history", "inventory_history_variant_id_fkey", {
    foreignKeys: {
      columns: "variant_id",
      references: "product_variants(id)",
      onDelete: "SET NULL",
      onUpdate: "RESTRICT",
    },
  });
  pgm.dropConstraint("inventory_history", "inventory_history_source_check");
  pgm.addConstraint("inventory_history", "inventory_history_source_check", {
    check:
      "source IN ('manual_adjustment','reservation','reservation_release','dispatch','failed_delivery_return','refund_return','catalog_deletion')",
  });
  pgm.addConstraint(
    "inventory_history",
    "inventory_history_catalog_deletion_check",
    {
      check:
        "source<>'catalog_deletion' OR (on_hand_before>0 AND on_hand_change=-on_hand_before AND on_hand_after=0 AND " +
        "reserved_before=0 AND reserved_change=0 AND reserved_after=0 AND reason IS NOT NULL AND " +
        "reason='catalog_deletion' AND actor_user_id IS NOT NULL AND source_reference_type IS NOT NULL AND " +
        "source_reference_type='catalog_variant' AND source_reference_id IS NOT NULL AND " +
        "source_reference_id=variant_id_snapshot::text)",
    }
  );
  pgm.sql(SNAPSHOT_FUNCTIONS);
  pgm.sql(`
    CREATE TRIGGER inventory_history_immutable_trigger
      BEFORE UPDATE OR DELETE ON inventory_history
      FOR EACH ROW EXECUTE FUNCTION prevent_inventory_history_changes();
  `);
  pgm.sql(CORRECTED_RETAINED_DELETE_FUNCTION);
  pgm.sql(CORRECTED_INVENTORY_DELETE_FUNCTION);
  pgm.sql(slugHistoryProtectionFunction(true));
  pgm.sql(imageProtectionFunction("corrected"));
}

export async function down(pgm) {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
          FROM inventory_history history
          LEFT JOIN product_variants variant ON variant.id=history.variant_id
          LEFT JOIN catalog_products product ON product.id=variant.product_id
         WHERE history.variant_id IS NULL
            OR history.source='catalog_deletion'
            OR variant.id IS NULL
            OR product.id IS NULL
            OR history.variant_id_snapshot IS DISTINCT FROM variant.id
            OR history.product_id_snapshot IS DISTINCT FROM variant.product_id
            OR history.product_name_snapshot IS DISTINCT FROM product.name
            OR history.sku_snapshot IS DISTINCT FROM variant.sku
      ) THEN
        RAISE EXCEPTION 'Migration 010 rollback would risk inventory history loss' USING ERRCODE='23514';
      END IF;
    END;
    $$;
  `);
  pgm.sql(imageProtectionFunction("original"));
  pgm.sql(slugHistoryProtectionFunction(false));
  pgm.sql(ORIGINAL_INVENTORY_DELETE_FUNCTION);
  pgm.sql(ORIGINAL_RETAINED_DELETE_FUNCTION);
  pgm.sql(`
    DROP TRIGGER inventory_history_immutable_trigger ON inventory_history;
    DROP TRIGGER inventory_history_snapshot_trigger ON inventory_history;
    DROP FUNCTION populate_inventory_history_snapshot();

    ALTER TABLE inventory_history
      DROP CONSTRAINT inventory_history_catalog_deletion_check,
      DROP CONSTRAINT inventory_history_source_check,
      DROP CONSTRAINT inventory_history_variant_id_fkey,
      DROP CONSTRAINT inventory_history_snapshot_text_check;
    ALTER TABLE inventory_history
      ALTER COLUMN variant_id SET NOT NULL;
    ALTER TABLE inventory_history
      ADD CONSTRAINT inventory_history_source_check CHECK (
        source IN ('manual_adjustment','reservation','reservation_release','dispatch','failed_delivery_return','refund_return')
      ),
      ADD CONSTRAINT inventory_history_variant_id_fkey FOREIGN KEY (variant_id)
        REFERENCES product_variants(id) ON DELETE RESTRICT ON UPDATE NO ACTION;
    DROP INDEX inventory_history_product_id_snapshot_index;
    DROP INDEX inventory_history_snapshot_variant_cursor_index;
    ALTER TABLE inventory_history
      DROP COLUMN product_id_snapshot,
      DROP COLUMN variant_id_snapshot,
      DROP COLUMN product_name_snapshot,
      DROP COLUMN sku_snapshot;

    CREATE OR REPLACE FUNCTION prevent_inventory_history_changes() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Inventory history is immutable' USING ERRCODE='23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_history_immutable_trigger
      BEFORE UPDATE OR DELETE ON inventory_history
      FOR EACH ROW EXECUTE FUNCTION prevent_inventory_history_changes();
  `);
}
