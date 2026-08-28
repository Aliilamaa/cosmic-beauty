const PRIOR_RETAINED_DELETE_FUNCTION = `
  CREATE OR REPLACE FUNCTION prevent_retained_catalog_delete() RETURNS trigger AS $$
  BEGIN
    RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
  END;
  $$ LANGUAGE plpgsql;
`;

const SAFE_RETAINED_DELETE_FUNCTION = `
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

const PRIOR_INVENTORY_DELETE_FUNCTION = `
  CREATE OR REPLACE FUNCTION prevent_inventory_level_delete() RETURNS trigger AS $$
  BEGIN
    RAISE EXCEPTION 'Inventory levels are retained records' USING ERRCODE = '23514';
  END;
  $$ LANGUAGE plpgsql;
`;

const SAFE_INVENTORY_DELETE_FUNCTION = `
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

const imageProtectionFunction = (allowSafeDelete) => `
  CREATE OR REPLACE FUNCTION protect_product_image() RETURNS trigger AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      ${
        allowSafeDelete
          ? `IF current_setting('cosmic_beauty.catalog_delete_scope', true) = 'product'
               AND EXISTS (
                 SELECT 1 FROM catalog_products
                  WHERE id = OLD.product_id AND status = 'draft'
                    AND first_published_at IS NULL AND activated_at IS NULL
                    AND restored_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM product_slug_history WHERE product_id = OLD.product_id)
               ) THEN
             RETURN OLD;
           END IF;`
          : ""
      }
      RAISE EXCEPTION 'Product image metadata is retained' USING ERRCODE = '23514';
    END IF;
    IF OLD.product_id IS DISTINCT FROM NEW.product_id THEN
      RAISE EXCEPTION 'A product image cannot move between products' USING ERRCODE = '23514';
    END IF;
    IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM product_variants WHERE gallery_image_id = OLD.id) THEN
        RAISE EXCEPTION 'An image assigned to a variant cannot be archived' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT 1 FROM catalog_products WHERE id = OLD.product_id AND status = 'active')
         AND NOT EXISTS (SELECT 1 FROM product_images WHERE product_id = OLD.product_id AND id <> OLD.id AND archived_at IS NULL) THEN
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

export async function up(pgm) {
  pgm.sql(SAFE_RETAINED_DELETE_FUNCTION);
  pgm.sql(SAFE_INVENTORY_DELETE_FUNCTION);
  pgm.sql(imageProtectionFunction(true));
}

export async function down(pgm) {
  pgm.sql(imageProtectionFunction(false));
  pgm.sql(PRIOR_INVENTORY_DELETE_FUNCTION);
  pgm.sql(PRIOR_RETAINED_DELETE_FUNCTION);
}
