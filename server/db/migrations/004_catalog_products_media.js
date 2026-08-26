function actorReference() {
  return {
    type: "uuid",
    references: "admin_users",
    onDelete: "RESTRICT",
  };
}

function timestamp(pgm) {
  return {
    type: "timestamptz",
    notNull: true,
    default: pgm.func("now()"),
  };
}

export async function up(pgm) {
  pgm.createTable("catalog_products", {
    id: { type: "uuid", primaryKey: true },
    name: { type: "varchar(160)", notNull: true },
    slug: { type: "varchar(200)", notNull: true },
    normalized_slug: {
      type: "varchar(200)",
      notNull: true,
      expressionGenerated: "lower(btrim(slug))",
    },
    brand_id: {
      type: "uuid",
      references: "catalog_brands",
      onDelete: "RESTRICT",
    },
    category_id: {
      type: "uuid",
      references: "catalog_categories",
      onDelete: "RESTRICT",
    },
    description: { type: "text" },
    ingredients: { type: "text" },
    how_to_use: { type: "text" },
    warnings: { type: "text" },
    status: { type: "varchar(20)", notNull: true, default: "draft" },
    is_featured: { type: "boolean", notNull: true, default: false },
    first_published_at: { type: "timestamptz" },
    activated_at: { type: "timestamptz" },
    activated_by_user_id: actorReference(),
    archived_at: { type: "timestamptz" },
    archived_by_user_id: actorReference(),
    restored_at: { type: "timestamptz" },
    restored_by_user_id: actorReference(),
    version: { type: "integer", notNull: true, default: 1 },
    created_at: timestamp(pgm),
    updated_at: timestamp(pgm),
    created_by_user_id: { ...actorReference(), notNull: true },
    updated_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("catalog_products", "catalog_products_name_check", {
    check: "name = btrim(name) AND length(name) > 0",
  });
  pgm.addConstraint("catalog_products", "catalog_products_slug_check", {
    check: "slug = normalized_slug AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'",
  });
  pgm.addConstraint(
    "catalog_products",
    "catalog_products_normalized_slug_unique",
    { unique: "normalized_slug" }
  );
  pgm.addConstraint("catalog_products", "catalog_products_content_check", {
    check:
      "(description IS NULL OR (description = btrim(description) AND length(description) BETWEEN 1 AND 10000)) AND " +
      "(ingredients IS NULL OR (ingredients = btrim(ingredients) AND length(ingredients) BETWEEN 1 AND 10000)) AND " +
      "(how_to_use IS NULL OR (how_to_use = btrim(how_to_use) AND length(how_to_use) BETWEEN 1 AND 10000)) AND " +
      "(warnings IS NULL OR (warnings = btrim(warnings) AND length(warnings) BETWEEN 1 AND 10000))",
  });
  pgm.addConstraint("catalog_products", "catalog_products_status_check", {
    check: "status IN ('draft', 'active', 'archived')",
  });
  pgm.addConstraint("catalog_products", "catalog_products_archive_check", {
    check:
      "(status = 'archived' AND archived_at IS NOT NULL AND archived_by_user_id IS NOT NULL) OR " +
      "(status <> 'archived' AND archived_at IS NULL AND archived_by_user_id IS NULL)",
  });
  pgm.addConstraint("catalog_products", "catalog_products_publication_check", {
    check:
      "((first_published_at IS NULL AND activated_at IS NULL AND activated_by_user_id IS NULL) OR " +
      "(first_published_at IS NOT NULL AND activated_at IS NOT NULL AND first_published_at >= created_at AND activated_at >= first_published_at AND activated_by_user_id IS NOT NULL)) AND " +
      "((restored_at IS NULL AND restored_by_user_id IS NULL) OR (restored_at IS NOT NULL AND restored_at >= created_at AND restored_by_user_id IS NOT NULL)) AND " +
      "(status <> 'active' OR first_published_at IS NOT NULL) AND " +
      "(archived_at IS NULL OR archived_at >= created_at)",
  });
  pgm.addConstraint("catalog_products", "catalog_products_version_check", {
    check: "version >= 1 AND updated_at >= created_at",
  });
  pgm.createIndex("catalog_products", ["status", "updated_at"]);
  pgm.createIndex("catalog_products", ["category_id", "status"]);
  pgm.createIndex("catalog_products", ["brand_id", "status"]);
  pgm.createIndex("catalog_products", ["is_featured", "status"]);

  pgm.sql(`
    CREATE FUNCTION protect_active_product_taxonomy_dependencies() RETURNS trigger AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(2026082300);
      IF TG_TABLE_NAME = 'catalog_categories' AND EXISTS (
        SELECT 1 FROM catalog_products
         WHERE category_id = NEW.id AND status = 'active'
      ) THEN
        RAISE EXCEPTION 'A category with Active products cannot be archived' USING ERRCODE = '23514';
      END IF;
      IF TG_TABLE_NAME = 'catalog_brands' AND EXISTS (
        SELECT 1 FROM catalog_products
         WHERE brand_id = NEW.id AND status = 'active'
      ) THEN
        RAISE EXCEPTION 'A brand with Active products cannot be archived' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER catalog_category_product_dependency_trigger
      BEFORE UPDATE OF is_active ON catalog_categories
      FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
      EXECUTE FUNCTION protect_active_product_taxonomy_dependencies();
    CREATE TRIGGER catalog_brand_product_dependency_trigger
      BEFORE UPDATE OF is_active ON catalog_brands
      FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
      EXECUTE FUNCTION protect_active_product_taxonomy_dependencies();
  `);

  pgm.createTable("product_slug_history", {
    id: { type: "uuid", primaryKey: true },
    product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    slug: { type: "varchar(200)", notNull: true },
    normalized_slug: {
      type: "varchar(200)",
      notNull: true,
      expressionGenerated: "lower(btrim(slug))",
    },
    replaced_at: timestamp(pgm),
    replaced_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("product_slug_history", "product_slug_history_slug_check", {
    check: "slug = normalized_slug AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'",
  });
  pgm.addConstraint(
    "product_slug_history",
    "product_slug_history_normalized_slug_unique",
    { unique: "normalized_slug" }
  );
  pgm.addConstraint(
    "product_slug_history",
    "product_slug_history_product_slug_unique",
    { unique: ["product_id", "normalized_slug"] }
  );
  pgm.createIndex("product_slug_history", ["product_id", "replaced_at"]);

  pgm.createTable("product_quick_facts", {
    id: { type: "uuid", primaryKey: true },
    product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    label: { type: "varchar(80)", notNull: true },
    value: { type: "varchar(500)", notNull: true },
    display_order: { type: "integer", notNull: true },
  });
  pgm.addConstraint("product_quick_facts", "product_quick_facts_text_check", {
    check:
      "label = btrim(label) AND value = btrim(value) AND length(label) > 0 AND length(value) > 0",
  });
  pgm.addConstraint("product_quick_facts", "product_quick_facts_order_check", {
    check: "display_order >= 0",
  });
  pgm.addConstraint("product_quick_facts", "product_quick_facts_order_unique", {
    unique: ["product_id", "display_order"],
  });

  pgm.createTable("product_option_types", {
    id: { type: "uuid", primaryKey: true },
    product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    name: { type: "varchar(160)", notNull: true },
    normalized_name: {
      type: "varchar(160)",
      notNull: true,
      expressionGenerated: "lower(btrim(name))",
    },
    display_order: { type: "integer", notNull: true },
    is_active: { type: "boolean", notNull: true, default: true },
    archived_at: { type: "timestamptz" },
    archived_by_user_id: actorReference(),
    created_at: timestamp(pgm),
    updated_at: timestamp(pgm),
    created_by_user_id: { ...actorReference(), notNull: true },
    updated_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("product_option_types", "product_option_types_name_check", {
    check: "name = btrim(name) AND length(name) > 0",
  });
  pgm.addConstraint(
    "product_option_types",
    "product_option_types_order_check",
    { check: "display_order >= 0" }
  );
  pgm.addConstraint(
    "product_option_types",
    "product_option_types_archive_check",
    {
      check:
        "(is_active AND archived_at IS NULL AND archived_by_user_id IS NULL) OR " +
        "(NOT is_active AND archived_at IS NOT NULL AND archived_at >= created_at AND archived_by_user_id IS NOT NULL)",
    }
  );
  pgm.addConstraint(
    "product_option_types",
    "product_option_types_timestamps_check",
    { check: "updated_at >= created_at" }
  );
  pgm.createIndex("product_option_types", ["product_id", "display_order"]);
  pgm.sql(
    "CREATE UNIQUE INDEX product_option_types_active_name_unique ON product_option_types (product_id, normalized_name) WHERE is_active"
  );

  pgm.createTable("product_option_values", {
    id: { type: "uuid", primaryKey: true },
    option_type_id: {
      type: "uuid",
      notNull: true,
      references: "product_option_types",
      onDelete: "RESTRICT",
    },
    value: { type: "varchar(160)", notNull: true },
    normalized_value: {
      type: "varchar(160)",
      notNull: true,
      expressionGenerated: "lower(btrim(value))",
    },
    display_order: { type: "integer", notNull: true },
    is_active: { type: "boolean", notNull: true, default: true },
    archived_at: { type: "timestamptz" },
    archived_by_user_id: actorReference(),
    created_at: timestamp(pgm),
    updated_at: timestamp(pgm),
    created_by_user_id: { ...actorReference(), notNull: true },
    updated_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint(
    "product_option_values",
    "product_option_values_value_check",
    { check: "value = btrim(value) AND length(value) > 0" }
  );
  pgm.addConstraint(
    "product_option_values",
    "product_option_values_order_check",
    { check: "display_order >= 0" }
  );
  pgm.addConstraint(
    "product_option_values",
    "product_option_values_archive_check",
    {
      check:
        "(is_active AND archived_at IS NULL AND archived_by_user_id IS NULL) OR " +
        "(NOT is_active AND archived_at IS NOT NULL AND archived_at >= created_at AND archived_by_user_id IS NOT NULL)",
    }
  );
  pgm.addConstraint(
    "product_option_values",
    "product_option_values_timestamps_check",
    { check: "updated_at >= created_at" }
  );
  pgm.addConstraint(
    "product_option_values",
    "product_option_values_identity_unique",
    { unique: ["id", "option_type_id"] }
  );
  pgm.createIndex("product_option_values", ["option_type_id", "display_order"]);
  pgm.sql(
    "CREATE UNIQUE INDEX product_option_values_active_value_unique ON product_option_values (option_type_id, normalized_value) WHERE is_active"
  );

  pgm.createTable("product_variants", {
    id: { type: "uuid", primaryKey: true },
    product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    sku: { type: "varchar(64)", notNull: true, unique: true },
    regular_price_cents: { type: "integer", notNull: true },
    sale_price_cents: { type: "integer" },
    low_stock_threshold: { type: "integer" },
    is_default: { type: "boolean", notNull: true, default: false },
    is_active: { type: "boolean", notNull: true, default: true },
    combination_key: { type: "text", notNull: true },
    version: { type: "integer", notNull: true, default: 1 },
    archived_at: { type: "timestamptz" },
    archived_by_user_id: actorReference(),
    created_at: timestamp(pgm),
    updated_at: timestamp(pgm),
    created_by_user_id: { ...actorReference(), notNull: true },
    updated_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("product_variants", "product_variants_sku_check", {
    check: "sku = upper(btrim(sku)) AND sku ~ '^[A-Z0-9._-]{2,64}$'",
  });
  pgm.addConstraint("product_variants", "product_variants_price_check", {
    check:
      "regular_price_cents > 0 AND (sale_price_cents IS NULL OR (sale_price_cents > 0 AND sale_price_cents < regular_price_cents))",
  });
  pgm.addConstraint("product_variants", "product_variants_threshold_check", {
    check: "low_stock_threshold IS NULL OR low_stock_threshold >= 0",
  });
  pgm.addConstraint("product_variants", "product_variants_default_key_check", {
    check:
      "(is_default AND combination_key = 'default') OR (NOT is_default AND combination_key <> 'default' AND length(combination_key) > 0)",
  });
  pgm.addConstraint("product_variants", "product_variants_archive_check", {
    check:
      "(is_active AND archived_at IS NULL AND archived_by_user_id IS NULL) OR " +
      "(NOT is_active AND archived_at IS NOT NULL AND archived_at >= created_at AND archived_by_user_id IS NOT NULL)",
  });
  pgm.addConstraint("product_variants", "product_variants_version_check", {
    check: "version >= 1 AND updated_at >= created_at",
  });
  pgm.addConstraint("product_variants", "product_variants_identity_unique", {
    unique: ["id", "product_id"],
  });
  pgm.createIndex("product_variants", ["product_id", "is_active"]);
  pgm.sql(
    "CREATE UNIQUE INDEX product_variants_active_combination_unique ON product_variants (product_id, combination_key) WHERE is_active"
  );

  pgm.createTable("variant_option_values", {
    variant_id: {
      type: "uuid",
      notNull: true,
      references: "product_variants",
      onDelete: "CASCADE",
    },
    option_type_id: {
      type: "uuid",
      notNull: true,
      references: "product_option_types",
      onDelete: "RESTRICT",
    },
    option_value_id: { type: "uuid", notNull: true },
  });
  pgm.addConstraint("variant_option_values", "variant_option_values_pk", {
    primaryKey: ["variant_id", "option_type_id"],
  });
  pgm.sql(`
    ALTER TABLE variant_option_values
      ADD CONSTRAINT variant_option_values_value_type_fk
      FOREIGN KEY (option_value_id, option_type_id)
      REFERENCES product_option_values (id, option_type_id)
      ON DELETE RESTRICT;
  `);
  pgm.createIndex("variant_option_values", "option_value_id");

  pgm.createTable("product_images", {
    id: { type: "uuid", primaryKey: true },
    product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    main_storage_key: { type: "text", unique: true },
    thumbnail_storage_key: { type: "text", unique: true },
    media_type: {
      type: "varchar(20)",
      notNull: true,
      default: "image/webp",
    },
    main_width: { type: "integer", notNull: true },
    main_height: { type: "integer", notNull: true },
    main_byte_size: { type: "integer", notNull: true },
    thumbnail_width: { type: "integer", notNull: true },
    thumbnail_height: { type: "integer", notNull: true },
    thumbnail_byte_size: { type: "integer", notNull: true },
    alt_text: { type: "varchar(300)", notNull: true },
    display_order: { type: "integer", notNull: true },
    version: { type: "integer", notNull: true, default: 1 },
    created_at: timestamp(pgm),
    created_by_user_id: { ...actorReference(), notNull: true },
    updated_at: timestamp(pgm),
    updated_by_user_id: { ...actorReference(), notNull: true },
    archived_at: { type: "timestamptz" },
    archived_by_user_id: actorReference(),
    restored_at: { type: "timestamptz" },
    restored_by_user_id: actorReference(),
    purge_after: { type: "timestamptz" },
    purged_at: { type: "timestamptz" },
    purged_by_user_id: actorReference(),
  });
  pgm.addConstraint("product_images", "product_images_identity_unique", {
    unique: ["id", "product_id"],
  });
  pgm.addConstraint("product_images", "product_images_output_limits_check", {
    check:
      "media_type = 'image/webp' AND main_width BETWEEN 1 AND 1600 AND main_height BETWEEN 1 AND 1600 AND " +
      "main_byte_size BETWEEN 1 AND 512000 AND thumbnail_width BETWEEN 1 AND 480 AND thumbnail_height BETWEEN 1 AND 480 AND " +
      "thumbnail_byte_size BETWEEN 1 AND 102400",
  });
  pgm.addConstraint("product_images", "product_images_alt_check", {
    check: "alt_text = btrim(alt_text) AND length(alt_text) > 0",
  });
  pgm.addConstraint("product_images", "product_images_order_check", {
    check: "display_order >= 0",
  });
  pgm.addConstraint("product_images", "product_images_version_check", {
    check: "version >= 1 AND updated_at >= created_at",
  });
  pgm.addConstraint("product_images", "product_images_storage_keys_check", {
    check:
      "(main_storage_key IS NULL AND thumbnail_storage_key IS NULL) OR " +
      "(main_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/main[.]webp$' AND " +
      "thumbnail_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/thumbnail[.]webp$' AND " +
      "split_part(main_storage_key, '/', 1) = split_part(thumbnail_storage_key, '/', 1))",
  });
  pgm.addConstraint("product_images", "product_images_lifecycle_check", {
    check:
      "((restored_at IS NULL AND restored_by_user_id IS NULL) OR (restored_at IS NOT NULL AND restored_at >= created_at AND restored_by_user_id IS NOT NULL)) AND (" +
      "(archived_at IS NULL AND archived_by_user_id IS NULL AND purge_after IS NULL AND purged_at IS NULL AND purged_by_user_id IS NULL AND main_storage_key IS NOT NULL AND thumbnail_storage_key IS NOT NULL) OR " +
      "(archived_at IS NOT NULL AND archived_at >= created_at AND archived_by_user_id IS NOT NULL AND purge_after IS NOT NULL AND purge_after >= archived_at + interval '30 days' AND purged_at IS NULL AND purged_by_user_id IS NULL AND main_storage_key IS NOT NULL AND thumbnail_storage_key IS NOT NULL) OR " +
      "(archived_at IS NOT NULL AND archived_at >= created_at AND archived_by_user_id IS NOT NULL AND purge_after IS NOT NULL AND purge_after >= archived_at + interval '30 days' AND purged_at IS NOT NULL AND purged_at >= purge_after AND main_storage_key IS NULL AND thumbnail_storage_key IS NULL))",
  });
  pgm.createIndex("product_images", ["product_id", "archived_at"]);
  pgm.createIndex("product_images", "purge_after", {
    where: "archived_at IS NOT NULL AND purged_at IS NULL",
  });
  pgm.sql(
    "CREATE UNIQUE INDEX product_images_active_order_unique ON product_images (product_id, display_order) WHERE archived_at IS NULL"
  );

  pgm.addColumns("product_variants", {
    gallery_image_id: { type: "uuid" },
  });
  pgm.sql(`
    ALTER TABLE product_variants
      ADD CONSTRAINT product_variants_gallery_image_fk
      FOREIGN KEY (gallery_image_id, product_id)
      REFERENCES product_images (id, product_id)
      ON DELETE RESTRICT;
  `);

  pgm.createTable("product_complete_look", {
    product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    related_product_id: {
      type: "uuid",
      notNull: true,
      references: "catalog_products",
      onDelete: "RESTRICT",
    },
    display_order: { type: "integer", notNull: true },
    created_at: timestamp(pgm),
    created_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("product_complete_look", "product_complete_look_pk", {
    primaryKey: ["product_id", "related_product_id"],
  });
  pgm.addConstraint(
    "product_complete_look",
    "product_complete_look_self_check",
    { check: "product_id <> related_product_id" }
  );
  pgm.addConstraint(
    "product_complete_look",
    "product_complete_look_order_check",
    { check: "display_order BETWEEN 0 AND 11" }
  );
  pgm.addConstraint(
    "product_complete_look",
    "product_complete_look_order_unique",
    { unique: ["product_id", "display_order"] }
  );

  pgm.createTable("catalog_image_cleanup_queue", {
    storage_key: { type: "text", primaryKey: true },
    created_at: timestamp(pgm),
    attempt_count: { type: "integer", notNull: true, default: 0 },
    next_attempt_at: timestamp(pgm),
  });
  pgm.addConstraint(
    "catalog_image_cleanup_queue",
    "catalog_image_cleanup_queue_attempt_check",
    {
      check:
        "attempt_count >= 0 AND next_attempt_at >= created_at AND storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/(main|thumbnail)[.]webp$'",
    }
  );
  pgm.createIndex("catalog_image_cleanup_queue", "next_attempt_at");

  pgm.sql(`
    CREATE FUNCTION reserve_catalog_slug() RETURNS trigger AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(2026082301);
      IF TG_TABLE_NAME = 'catalog_products' THEN
        IF EXISTS (
          SELECT 1 FROM product_slug_history WHERE normalized_slug = lower(btrim(NEW.slug))
        ) THEN
          RAISE EXCEPTION 'Product slug is permanently reserved' USING ERRCODE = '23505';
        END IF;
        IF TG_OP = 'UPDATE' AND OLD.first_published_at IS NOT NULL
           AND NEW.first_published_at IS DISTINCT FROM OLD.first_published_at THEN
          RAISE EXCEPTION 'First publication timestamp is immutable' USING ERRCODE = '23514';
        END IF;
      ELSE
        IF EXISTS (
          SELECT 1 FROM catalog_products WHERE normalized_slug = lower(btrim(NEW.slug))
        ) THEN
          RAISE EXCEPTION 'Historical slug collides with a current product' USING ERRCODE = '23505';
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER catalog_products_slug_reservation_trigger
      BEFORE INSERT OR UPDATE OF slug, first_published_at ON catalog_products
      FOR EACH ROW EXECUTE FUNCTION reserve_catalog_slug();
    CREATE TRIGGER product_slug_history_reservation_trigger
      BEFORE INSERT ON product_slug_history
      FOR EACH ROW EXECUTE FUNCTION reserve_catalog_slug();

    CREATE FUNCTION protect_product_slug_history() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Product slug history is immutable' USING ERRCODE = '23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_slug_history_immutable_trigger
      BEFORE UPDATE OR DELETE ON product_slug_history
      FOR EACH ROW EXECUTE FUNCTION protect_product_slug_history();

    CREATE FUNCTION prevent_retained_catalog_delete() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'This catalog record must be archived, not deleted' USING ERRCODE = '23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER catalog_products_delete_trigger BEFORE DELETE ON catalog_products FOR EACH ROW EXECUTE FUNCTION prevent_retained_catalog_delete();
    CREATE TRIGGER product_option_types_delete_trigger BEFORE DELETE ON product_option_types FOR EACH ROW EXECUTE FUNCTION prevent_retained_catalog_delete();
    CREATE TRIGGER product_option_values_delete_trigger BEFORE DELETE ON product_option_values FOR EACH ROW EXECUTE FUNCTION prevent_retained_catalog_delete();
    CREATE TRIGGER product_variants_delete_trigger BEFORE DELETE ON product_variants FOR EACH ROW EXECUTE FUNCTION prevent_retained_catalog_delete();
    CREATE TRIGGER product_images_delete_trigger BEFORE DELETE ON product_images FOR EACH ROW EXECUTE FUNCTION prevent_retained_catalog_delete();

    CREATE FUNCTION prevent_catalog_ownership_change() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Catalog ownership references are immutable' USING ERRCODE = '23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_option_types_owner_trigger
      BEFORE UPDATE OF product_id ON product_option_types
      FOR EACH ROW WHEN (OLD.product_id IS DISTINCT FROM NEW.product_id)
      EXECUTE FUNCTION prevent_catalog_ownership_change();
    CREATE TRIGGER product_option_values_owner_trigger
      BEFORE UPDATE OF option_type_id ON product_option_values
      FOR EACH ROW WHEN (OLD.option_type_id IS DISTINCT FROM NEW.option_type_id)
      EXECUTE FUNCTION prevent_catalog_ownership_change();
    CREATE TRIGGER product_variants_owner_trigger
      BEFORE UPDATE OF product_id ON product_variants
      FOR EACH ROW WHEN (OLD.product_id IS DISTINCT FROM NEW.product_id)
      EXECUTE FUNCTION prevent_catalog_ownership_change();
    CREATE TRIGGER variant_option_values_owner_trigger
      BEFORE UPDATE OF variant_id, option_type_id ON variant_option_values
      FOR EACH ROW WHEN (OLD.variant_id IS DISTINCT FROM NEW.variant_id OR OLD.option_type_id IS DISTINCT FROM NEW.option_type_id)
      EXECUTE FUNCTION prevent_catalog_ownership_change();

    CREATE FUNCTION enforce_catalog_collection_limit() RETURNS trigger AS $$
    DECLARE current_count integer;
    BEGIN
      IF TG_TABLE_NAME = 'product_quick_facts' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(NEW.product_id::text, 20260825));
        SELECT count(*) INTO current_count FROM product_quick_facts
          WHERE product_id = NEW.product_id AND id <> NEW.id;
        IF current_count >= 20 THEN
          RAISE EXCEPTION 'A product may have at most twenty Quick Facts' USING ERRCODE = '23514';
        END IF;
      ELSIF TG_TABLE_NAME = 'product_option_types' AND NEW.is_active THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(NEW.product_id::text, 20260826));
        SELECT count(*) INTO current_count FROM product_option_types
          WHERE product_id = NEW.product_id AND is_active AND id <> NEW.id;
        IF current_count >= 5 THEN
          RAISE EXCEPTION 'A product may have at most five active option types' USING ERRCODE = '23514';
        END IF;
      ELSIF TG_TABLE_NAME = 'product_option_values' AND NEW.is_active THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(NEW.option_type_id::text, 20260827));
        SELECT count(*) INTO current_count FROM product_option_values
          WHERE option_type_id = NEW.option_type_id AND is_active AND id <> NEW.id;
        IF current_count >= 100 THEN
          RAISE EXCEPTION 'An option type may have at most one hundred active values' USING ERRCODE = '23514';
        END IF;
      ELSIF TG_TABLE_NAME = 'product_variants' AND NEW.is_active THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(NEW.product_id::text, 20260829));
        SELECT count(*) INTO current_count FROM product_variants
          WHERE product_id = NEW.product_id AND is_active AND id <> NEW.id;
        IF current_count >= 500 THEN
          RAISE EXCEPTION 'A product may have at most five hundred active variants' USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_quick_facts_limit_trigger BEFORE INSERT OR UPDATE ON product_quick_facts FOR EACH ROW EXECUTE FUNCTION enforce_catalog_collection_limit();
    CREATE TRIGGER product_option_types_limit_trigger BEFORE INSERT OR UPDATE ON product_option_types FOR EACH ROW EXECUTE FUNCTION enforce_catalog_collection_limit();
    CREATE TRIGGER product_option_values_limit_trigger BEFORE INSERT OR UPDATE ON product_option_values FOR EACH ROW EXECUTE FUNCTION enforce_catalog_collection_limit();
    CREATE TRIGGER product_variants_limit_trigger BEFORE INSERT OR UPDATE OF product_id, is_active ON product_variants FOR EACH ROW EXECUTE FUNCTION enforce_catalog_collection_limit();

    CREATE FUNCTION validate_variant_assignment() RETURNS trigger AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
          FROM product_variants variant
          JOIN product_option_types option_type ON option_type.id = NEW.option_type_id
         WHERE variant.id = NEW.variant_id
           AND variant.product_id = option_type.product_id
      ) THEN
        RAISE EXCEPTION 'Variant option values must belong to the same product' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER variant_option_values_product_trigger
      BEFORE INSERT OR UPDATE ON variant_option_values
      FOR EACH ROW EXECUTE FUNCTION validate_variant_assignment();

    CREATE FUNCTION validate_variant_gallery_image() RETURNS trigger AS $$
    BEGIN
      IF NEW.gallery_image_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM product_images image
         WHERE image.id = NEW.gallery_image_id
           AND image.product_id = NEW.product_id
           AND image.archived_at IS NULL
           AND image.purged_at IS NULL
      ) THEN
        RAISE EXCEPTION 'A variant gallery image must be an active image for the same product' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_variants_gallery_trigger
      BEFORE INSERT OR UPDATE OF gallery_image_id, product_id ON product_variants
      FOR EACH ROW EXECUTE FUNCTION validate_variant_gallery_image();

    CREATE FUNCTION validate_variant_integrity_for(product_uuid uuid) RETURNS void AS $$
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

    CREATE FUNCTION validate_product_activation_for(product_uuid uuid) RETURNS void AS $$
    DECLARE product_record catalog_products%ROWTYPE;
    BEGIN
      PERFORM pg_advisory_xact_lock(2026082300);
      SELECT * INTO product_record FROM catalog_products WHERE id = product_uuid;
      IF NOT FOUND OR product_record.status <> 'active' THEN
        RETURN;
      END IF;
      IF product_record.brand_id IS NULL OR product_record.category_id IS NULL
         OR product_record.description IS NULL OR length(btrim(product_record.description)) = 0 THEN
        RAISE EXCEPTION 'Active products require a brand, category, and description' USING ERRCODE = '23514';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM catalog_brands WHERE id = product_record.brand_id AND is_active)
         OR NOT EXISTS (
           SELECT 1 FROM catalog_categories category
           LEFT JOIN catalog_categories parent ON parent.id = category.parent_id
           WHERE category.id = product_record.category_id
             AND category.is_active
             AND (category.parent_id IS NULL OR parent.is_active)
         ) THEN
        RAISE EXCEPTION 'Active products require active brand and category references' USING ERRCODE = '23514';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM product_images
         WHERE product_id = product_uuid AND archived_at IS NULL AND purged_at IS NULL
      ) THEN
        RAISE EXCEPTION 'Active products require at least one active image' USING ERRCODE = '23514';
      END IF;
      PERFORM validate_variant_integrity_for(product_uuid);
    END;
    $$ LANGUAGE plpgsql;

    CREATE FUNCTION enforce_variant_integrity() RETURNS trigger AS $$
    DECLARE product_uuid uuid;
    BEGIN
      IF TG_TABLE_NAME = 'catalog_products' THEN product_uuid := COALESCE(NEW.id, OLD.id);
      ELSIF TG_TABLE_NAME = 'product_variants' THEN product_uuid := COALESCE(NEW.product_id, OLD.product_id);
      ELSIF TG_TABLE_NAME = 'product_option_types' THEN product_uuid := COALESCE(NEW.product_id, OLD.product_id);
      ELSIF TG_TABLE_NAME = 'product_option_values' THEN
        SELECT product_id INTO product_uuid FROM product_option_types
          WHERE id = COALESCE(NEW.option_type_id, OLD.option_type_id);
      ELSE
        SELECT product_id INTO product_uuid FROM product_variants
          WHERE id = COALESCE(NEW.variant_id, OLD.variant_id);
      END IF;
      PERFORM validate_variant_integrity_for(product_uuid);
      IF TG_TABLE_NAME = 'catalog_products' THEN
        PERFORM validate_product_activation_for(product_uuid);
      END IF;
      RETURN COALESCE(NEW, OLD);
    END;
    $$ LANGUAGE plpgsql;
    CREATE CONSTRAINT TRIGGER catalog_products_activation_integrity AFTER INSERT OR UPDATE ON catalog_products DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_variant_integrity();
    CREATE CONSTRAINT TRIGGER product_variants_integrity AFTER INSERT OR UPDATE OR DELETE ON product_variants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_variant_integrity();
    CREATE CONSTRAINT TRIGGER product_option_types_integrity AFTER INSERT OR UPDATE OR DELETE ON product_option_types DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_variant_integrity();
    CREATE CONSTRAINT TRIGGER product_option_values_integrity AFTER INSERT OR UPDATE OR DELETE ON product_option_values DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_variant_integrity();
    CREATE CONSTRAINT TRIGGER variant_option_values_integrity AFTER INSERT OR UPDATE OR DELETE ON variant_option_values DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION enforce_variant_integrity();

    CREATE FUNCTION protect_product_image() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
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
           AND NOT EXISTS (
             SELECT 1 FROM product_images
              WHERE product_id = OLD.product_id AND id <> OLD.id AND archived_at IS NULL
           ) THEN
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
    CREATE TRIGGER product_images_lifecycle_trigger
      BEFORE UPDATE OF product_id, archived_at, restored_at, purged_at, main_storage_key, thumbnail_storage_key OR DELETE ON product_images
      FOR EACH ROW EXECUTE FUNCTION protect_product_image();

    CREATE FUNCTION protect_product_image_limit() RETURNS trigger AS $$
    BEGIN
      IF NEW.archived_at IS NULL THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(NEW.product_id::text, 20260823));
        IF (SELECT count(*) FROM product_images WHERE product_id = NEW.product_id AND archived_at IS NULL AND id <> NEW.id) >= 6 THEN
          RAISE EXCEPTION 'A product may have at most six active images' USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_images_limit_trigger BEFORE INSERT OR UPDATE OF product_id, archived_at ON product_images FOR EACH ROW EXECUTE FUNCTION protect_product_image_limit();

    CREATE FUNCTION protect_complete_look() RETURNS trigger AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.product_id::text, 20260828));
      IF NOT EXISTS (
        SELECT 1 FROM catalog_products
         WHERE id = NEW.related_product_id AND status <> 'archived'
      ) THEN
        RAISE EXCEPTION 'Complete the Look targets cannot be Archived' USING ERRCODE = '23514';
      END IF;
      IF (SELECT count(*) FROM product_complete_look WHERE product_id = NEW.product_id AND related_product_id <> NEW.related_product_id) >= 12 THEN
        RAISE EXCEPTION 'Complete the Look allows at most twelve products' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_complete_look_integrity_trigger BEFORE INSERT OR UPDATE ON product_complete_look FOR EACH ROW EXECUTE FUNCTION protect_complete_look();
  `);
}

export async function down(pgm) {
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_brand_product_dependency_trigger ON catalog_brands"
  );
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_category_product_dependency_trigger ON catalog_categories"
  );
  pgm.sql(
    "DROP FUNCTION IF EXISTS protect_active_product_taxonomy_dependencies()"
  );
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_complete_look_integrity_trigger ON product_complete_look"
  );
  pgm.sql("DROP FUNCTION IF EXISTS protect_complete_look()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_images_limit_trigger ON product_images"
  );
  pgm.sql("DROP FUNCTION IF EXISTS protect_product_image_limit()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_images_lifecycle_trigger ON product_images"
  );
  pgm.sql("DROP FUNCTION IF EXISTS protect_product_image()");
  for (const [trigger, table] of [
    ["variant_option_values_integrity", "variant_option_values"],
    ["product_option_values_integrity", "product_option_values"],
    ["product_option_types_integrity", "product_option_types"],
    ["product_variants_integrity", "product_variants"],
    ["catalog_products_activation_integrity", "catalog_products"],
  ])
    pgm.sql(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
  pgm.sql(`
    DO $$
    DECLARE
      integrity_function oid := to_regprocedure('enforce_variant_integrity()');
      dependency record;
    BEGIN
      IF integrity_function IS NULL THEN
        RETURN;
      END IF;
      FOR dependency IN
        SELECT namespace.nspname schema_name,
               relation.relname table_name,
               trigger.tgname trigger_name
          FROM pg_trigger trigger
          JOIN pg_class relation ON relation.oid = trigger.tgrelid
          JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
         WHERE trigger.tgfoid = integrity_function
           AND NOT trigger.tgisinternal
      LOOP
        IF dependency.schema_name <> current_schema()
           OR dependency.table_name NOT IN (
             'catalog_products',
             'product_variants',
             'product_option_types',
             'product_option_values',
             'variant_option_values'
           ) THEN
          RAISE EXCEPTION
            'Unexpected enforce_variant_integrity trigger dependency %.%:%',
            dependency.schema_name,
            dependency.table_name,
            dependency.trigger_name
            USING ERRCODE = '2BP01';
        END IF;
        EXECUTE format(
          'DROP TRIGGER IF EXISTS %I ON %I.%I',
          dependency.trigger_name,
          dependency.schema_name,
          dependency.table_name
        );
      END LOOP;
      IF EXISTS (
        SELECT 1 FROM pg_trigger
         WHERE tgfoid = integrity_function AND NOT tgisinternal
      ) THEN
        RAISE EXCEPTION 'enforce_variant_integrity trigger cleanup is incomplete'
          USING ERRCODE = '2BP01';
      END IF;
    END;
    $$;
  `);
  pgm.sql("DROP FUNCTION IF EXISTS enforce_variant_integrity()");
  pgm.sql("DROP FUNCTION IF EXISTS validate_product_activation_for(uuid)");
  pgm.sql("DROP FUNCTION IF EXISTS validate_variant_integrity_for(uuid)");
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_variants_gallery_trigger ON product_variants"
  );
  pgm.sql("DROP FUNCTION IF EXISTS validate_variant_gallery_image()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS variant_option_values_product_trigger ON variant_option_values"
  );
  pgm.sql("DROP FUNCTION IF EXISTS validate_variant_assignment()");
  for (const [trigger, table] of [
    ["product_variants_limit_trigger", "product_variants"],
    ["product_option_values_limit_trigger", "product_option_values"],
    ["product_option_types_limit_trigger", "product_option_types"],
    ["product_quick_facts_limit_trigger", "product_quick_facts"],
  ])
    pgm.sql(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
  pgm.sql("DROP FUNCTION IF EXISTS enforce_catalog_collection_limit()");
  for (const [trigger, table] of [
    ["variant_option_values_owner_trigger", "variant_option_values"],
    ["product_variants_owner_trigger", "product_variants"],
    ["product_option_values_owner_trigger", "product_option_values"],
    ["product_option_types_owner_trigger", "product_option_types"],
  ])
    pgm.sql(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
  pgm.sql("DROP FUNCTION IF EXISTS prevent_catalog_ownership_change()");
  for (const [trigger, table] of [
    ["product_images_delete_trigger", "product_images"],
    ["product_variants_delete_trigger", "product_variants"],
    ["product_option_values_delete_trigger", "product_option_values"],
    ["product_option_types_delete_trigger", "product_option_types"],
    ["catalog_products_delete_trigger", "catalog_products"],
  ])
    pgm.sql(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
  pgm.sql("DROP FUNCTION IF EXISTS prevent_retained_catalog_delete()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_slug_history_immutable_trigger ON product_slug_history"
  );
  pgm.sql("DROP FUNCTION IF EXISTS protect_product_slug_history()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_slug_history_reservation_trigger ON product_slug_history"
  );
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_products_slug_reservation_trigger ON catalog_products"
  );
  pgm.sql("DROP FUNCTION IF EXISTS reserve_catalog_slug()");
  pgm.sql(
    "ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS product_variants_gallery_image_fk"
  );
  pgm.dropColumns("product_variants", ["gallery_image_id"]);
  pgm.dropTable("catalog_image_cleanup_queue");
  pgm.dropTable("product_complete_look");
  pgm.dropTable("product_images");
  pgm.dropTable("variant_option_values");
  pgm.dropTable("product_variants");
  pgm.dropTable("product_option_values");
  pgm.dropTable("product_option_types");
  pgm.dropTable("product_quick_facts");
  pgm.dropTable("product_slug_history");
  pgm.dropTable("catalog_products");
}
