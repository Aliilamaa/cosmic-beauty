function timestamp(pgm) {
  return { type: "timestamptz", notNull: true, default: pgm.func("now()") };
}

export async function up(pgm) {
  pgm.createTable("category_images", {
    id: { type: "uuid", primaryKey: true },
    main_storage_key: { type: "text", notNull: true, unique: true },
    thumbnail_storage_key: { type: "text", notNull: true, unique: true },
    media_type: { type: "varchar(20)", notNull: true, default: "image/webp" },
    main_width: { type: "integer", notNull: true },
    main_height: { type: "integer", notNull: true },
    main_byte_size: { type: "integer", notNull: true },
    thumbnail_width: { type: "integer", notNull: true },
    thumbnail_height: { type: "integer", notNull: true },
    thumbnail_byte_size: { type: "integer", notNull: true },
    created_by_user_id: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    created_at: timestamp(pgm),
    updated_at: timestamp(pgm),
  });
  pgm.addConstraint("category_images", "category_images_output_limits_check", {
    check:
      "media_type='image/webp' AND main_width BETWEEN 1 AND 1600 AND main_height BETWEEN 1 AND 1600 AND " +
      "main_byte_size BETWEEN 1 AND 512000 AND thumbnail_width BETWEEN 1 AND 480 AND thumbnail_height BETWEEN 1 AND 480 AND " +
      "thumbnail_byte_size BETWEEN 1 AND 102400",
  });
  pgm.addConstraint("category_images", "category_images_storage_keys_check", {
    check:
      "main_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/main[.]webp$' AND " +
      "thumbnail_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/thumbnail[.]webp$' AND " +
      "split_part(main_storage_key,'/',1)=split_part(thumbnail_storage_key,'/',1)",
  });
  pgm.addColumns("catalog_categories", {
    image_id: {
      type: "uuid",
      references: "category_images",
      onDelete: "RESTRICT",
    },
  });
  pgm.createIndex("catalog_categories", "image_id", {
    unique: true,
    where: "image_id IS NOT NULL",
    name: "catalog_categories_image_unique",
  });
  pgm.createTable("category_image_cleanup_queue", {
    storage_key: { type: "text", primaryKey: true },
    attempt_count: { type: "integer", notNull: true, default: 0 },
    next_attempt_at: timestamp(pgm),
    created_at: timestamp(pgm),
  });
  pgm.addConstraint(
    "category_image_cleanup_queue",
    "category_image_cleanup_queue_check",
    {
      check:
        "attempt_count>=0 AND next_attempt_at>=created_at AND storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/(main|thumbnail)[.]webp$'",
    }
  );
  pgm.createIndex("category_image_cleanup_queue", "next_attempt_at");
}

export async function down(pgm) {
  pgm.sql(`DO $$ BEGIN
    IF EXISTS(SELECT 1 FROM catalog_categories WHERE image_id IS NOT NULL)
      OR EXISTS(SELECT 1 FROM category_images)
      OR EXISTS(SELECT 1 FROM category_image_cleanup_queue)
    THEN RAISE EXCEPTION 'Migration 026 rollback would delete Category image data or pending cleanup work' USING ERRCODE='23514';
    END IF;
  END; $$;`);
  pgm.dropTable("category_image_cleanup_queue");
  pgm.dropIndex("catalog_categories", "image_id", {
    name: "catalog_categories_image_unique",
  });
  pgm.dropColumns("catalog_categories", ["image_id"]);
  pgm.dropTable("category_images");
}
