/* Persisted Brand logos.
 *
 * A Brand had no image of its own: the logo shown in Admin and on the
 * storefront came entirely from a client-bundled pack matched by exact slug
 * equality, so a Brand whose name did not slugify onto a packaged filename
 * could never have one. This adds the persisted half.
 *
 * Shaped on content_images (017) rather than product_images (004), because a
 * Brand logo is the same problem as the homepage hero -- one optional image
 * hanging off one versioned row -- and not the same problem as a product
 * gallery. In particular there is deliberately no archive/restore/purge
 * lifecycle here: a Brand logo has no restore affordance in the UI, so
 * 30-day retention columns would only accumulate rows nothing can ever act
 * on. Replacement and removal clean up immediately, after the owning row's
 * mutation has committed.
 *
 * catalog_brands.logo_image_id is nullable with no default, so every
 * existing Brand stays valid and keeps resolving through the pack fallback.
 * No backfill.
 */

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
  pgm.createTable("brand_images", {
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
    alt_text: { type: "varchar(300)", notNull: true, default: "" },
    created_by_user_id: { ...actorReference(), notNull: true },
    created_at: timestamp(pgm),
  });
  /* The sharp limits restated in SQL. The processing pipeline already
     enforces these, but the database is the thing that cannot be bypassed
     by a future caller that forgets to go through it. */
  pgm.addConstraint("brand_images", "brand_images_output_limits_check", {
    check:
      "media_type='image/webp' AND main_width BETWEEN 1 AND 1600 AND main_height BETWEEN 1 AND 1600 AND " +
      "main_byte_size BETWEEN 1 AND 512000 AND thumbnail_width BETWEEN 1 AND 480 AND thumbnail_height BETWEEN 1 AND 480 AND " +
      "thumbnail_byte_size BETWEEN 1 AND 102400",
  });
  pgm.addConstraint("brand_images", "brand_images_alt_check", {
    check: "alt_text=btrim(alt_text) AND length(alt_text)<=300",
  });
  /* Storage keys are generated, never client-supplied. Pinning the shape in
     SQL means a row can only ever name a path the storage adapter's own
     regex would also accept, and that both renditions belong to one image. */
  pgm.addConstraint("brand_images", "brand_images_storage_keys_check", {
    check:
      "main_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/main[.]webp$' AND " +
      "thumbnail_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/thumbnail[.]webp$' AND " +
      "split_part(main_storage_key,'/',1)=split_part(thumbnail_storage_key,'/',1)",
  });

  /* RESTRICT, not SET NULL or CASCADE: deleting an image row that a Brand
     still points at is a bug, and the FK should say so rather than quietly
     blanking the Brand. The service clears the reference first, in the same
     transaction, and only then deletes the image. */
  pgm.addColumns("catalog_brands", {
    logo_image_id: {
      type: "uuid",
      references: "brand_images",
      onDelete: "RESTRICT",
    },
  });

  /* One image belongs to exactly one Brand.

     Without this, two Brands could point at the same brand_images row and
     the cleanup semantics would quietly break: replacing one Brand's logo
     would find the row still referenced, decline to collect it, and leave
     the other Brand's files alive but unreachable through the first -- or
     worse, a Brand delete would strand a row nothing collects. A partial
     index rather than a plain UNIQUE so the many NULL rows are not indexed;
     Postgres would permit duplicate NULLs either way, but there is no
     reason to carry them. */
  pgm.createIndex("catalog_brands", "logo_image_id", {
    unique: true,
    where: "logo_image_id IS NOT NULL",
    name: "catalog_brands_logo_image_unique",
  });

  /* Durable delete queue, same contract as the content and catalog queues:
     a key is written here before the file is created and removed once the
     owning row commits, so a crash between the two leaves a reapable
     record rather than an orphaned file. */
  pgm.createTable("brand_image_cleanup_queue", {
    storage_key: { type: "text", primaryKey: true },
    attempt_count: { type: "integer", notNull: true, default: 0 },
    next_attempt_at: timestamp(pgm),
    created_at: timestamp(pgm),
  });
  pgm.addConstraint(
    "brand_image_cleanup_queue",
    "brand_image_cleanup_queue_check",
    {
      check:
        "attempt_count>=0 AND next_attempt_at>=created_at AND storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/(main|thumbnail)[.]webp$'",
    }
  );
  pgm.createIndex("brand_image_cleanup_queue", "next_attempt_at");
}

export async function down(pgm) {
  /* Stored files are intentionally never deleted by a schema rollback --
     the same stance as 017. Refuse rather than silently strip logos off
     Brands or drop cleanup work that still owes the disk a deletion. */
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS(SELECT 1 FROM catalog_brands WHERE logo_image_id IS NOT NULL)
        OR EXISTS(SELECT 1 FROM brand_images)
        OR EXISTS(SELECT 1 FROM brand_image_cleanup_queue)
      THEN
        RAISE EXCEPTION 'Migration 023 rollback would delete Brand logo data or pending cleanup work'
          USING ERRCODE='23514';
      END IF;
    END;
    $$;
  `);
  pgm.dropTable("brand_image_cleanup_queue");
  pgm.dropIndex("catalog_brands", "logo_image_id", {
    name: "catalog_brands_logo_image_unique",
  });
  pgm.dropColumns("catalog_brands", ["logo_image_id"]);
  pgm.dropTable("brand_images");
}
