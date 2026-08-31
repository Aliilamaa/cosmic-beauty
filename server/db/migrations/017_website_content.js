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
  pgm.createTable("content_images", {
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
  pgm.addConstraint("content_images", "content_images_output_limits_check", {
    check:
      "media_type='image/webp' AND main_width BETWEEN 1 AND 1600 AND main_height BETWEEN 1 AND 1600 AND " +
      "main_byte_size BETWEEN 1 AND 512000 AND thumbnail_width BETWEEN 1 AND 480 AND thumbnail_height BETWEEN 1 AND 480 AND " +
      "thumbnail_byte_size BETWEEN 1 AND 102400",
  });
  pgm.addConstraint("content_images", "content_images_alt_check", {
    check: "alt_text=btrim(alt_text) AND length(alt_text)<=300",
  });
  pgm.addConstraint("content_images", "content_images_storage_keys_check", {
    check:
      "main_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/main[.]webp$' AND " +
      "thumbnail_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/thumbnail[.]webp$' AND " +
      "split_part(main_storage_key,'/',1)=split_part(thumbnail_storage_key,'/',1)",
  });

  pgm.createTable("content_homepage", {
    id: { type: "smallint", primaryKey: true },
    kicker: { type: "varchar(120)" },
    heading: { type: "varchar(120)", notNull: true },
    supporting_text: { type: "varchar(300)" },
    cta_label: { type: "varchar(40)", notNull: true },
    cta_path: { type: "varchar(20)", notNull: true },
    hero_image_id: {
      type: "uuid",
      references: "content_images",
      onDelete: "RESTRICT",
    },
    version: { type: "integer", notNull: true, default: 1 },
    created_at: timestamp(pgm),
    updated_at: timestamp(pgm),
    updated_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("content_homepage", "content_homepage_singleton_check", {
    check: "id=1",
  });
  pgm.addConstraint("content_homepage", "content_homepage_text_check", {
    check:
      "(kicker IS NULL OR (kicker=btrim(kicker) AND length(kicker) BETWEEN 1 AND 120)) AND " +
      "heading=btrim(heading) AND length(heading) BETWEEN 1 AND 120 AND " +
      "(supporting_text IS NULL OR (supporting_text=btrim(supporting_text) AND length(supporting_text) BETWEEN 1 AND 300)) AND " +
      "cta_label=btrim(cta_label) AND length(cta_label) BETWEEN 1 AND 40",
  });
  pgm.addConstraint("content_homepage", "content_homepage_cta_check", {
    check: "cta_path IN ('/','/shop','/about','/track-order')",
  });
  pgm.addConstraint("content_homepage", "content_homepage_version_check", {
    check: "version>=1 AND updated_at>=created_at",
  });

  pgm.createTable("content_about", {
    id: { type: "smallint", primaryKey: true },
    heading: { type: "varchar(120)", notNull: true },
    body: { type: "text", notNull: true },
    image_id: {
      type: "uuid",
      references: "content_images",
      onDelete: "RESTRICT",
    },
    version: { type: "integer", notNull: true, default: 1 },
    created_at: timestamp(pgm),
    updated_at: timestamp(pgm),
    updated_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("content_about", "content_about_singleton_check", {
    check: "id=1",
  });
  pgm.addConstraint("content_about", "content_about_text_check", {
    check:
      "heading=btrim(heading) AND length(heading) BETWEEN 1 AND 120 AND body=btrim(body) AND length(body) BETWEEN 1 AND 8000",
  });
  pgm.addConstraint("content_about", "content_about_version_check", {
    check: "version>=1 AND updated_at>=created_at",
  });

  pgm.createTable("content_policies", {
    id: { type: "uuid", primaryKey: true },
    slug: { type: "varchar(40)", notNull: true },
    version: { type: "integer", notNull: true },
    title: { type: "varchar(120)", notNull: true },
    body: { type: "text", notNull: true },
    created_at: timestamp(pgm),
    created_by_user_id: { ...actorReference(), notNull: true },
  });
  pgm.addConstraint("content_policies", "content_policies_slug_check", {
    check: "slug IN ('delivery','cancellation-refund','privacy','terms')",
  });
  pgm.addConstraint("content_policies", "content_policies_text_check", {
    check:
      "version>=1 AND title=btrim(title) AND length(title) BETWEEN 1 AND 120 AND body=btrim(body) AND length(body) BETWEEN 1 AND 40000",
  });
  pgm.addConstraint(
    "content_policies",
    "content_policies_slug_version_unique",
    {
      unique: ["slug", "version"],
    }
  );
  pgm.sql(
    "CREATE INDEX content_policies_slug_version_desc_idx ON content_policies(slug,version DESC)"
  );
  pgm.sql(`
    CREATE FUNCTION protect_content_policy_versions() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Published policy versions are immutable' USING ERRCODE='23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER content_policies_immutable_trigger
      BEFORE UPDATE OR DELETE ON content_policies
      FOR EACH ROW EXECUTE FUNCTION protect_content_policy_versions();
  `);

  pgm.createTable("content_image_cleanup_queue", {
    storage_key: { type: "text", primaryKey: true },
    attempt_count: { type: "integer", notNull: true, default: 0 },
    next_attempt_at: timestamp(pgm),
    created_at: timestamp(pgm),
  });
  pgm.addConstraint(
    "content_image_cleanup_queue",
    "content_image_cleanup_queue_check",
    {
      check:
        "attempt_count>=0 AND next_attempt_at>=created_at AND storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/(main|thumbnail)[.]webp$'",
    }
  );
  pgm.createIndex("content_image_cleanup_queue", "next_attempt_at");
}

export async function down(pgm) {
  // Files in CONTENT_IMAGE_STORAGE_DIR are intentionally never deleted by a schema rollback.
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS(SELECT 1 FROM content_homepage)
        OR EXISTS(SELECT 1 FROM content_about)
        OR EXISTS(SELECT 1 FROM content_policies)
        OR EXISTS(SELECT 1 FROM content_images)
        OR EXISTS(SELECT 1 FROM content_image_cleanup_queue)
      THEN
        RAISE EXCEPTION 'Migration 017 rollback would delete Website Content data or pending cleanup work'
          USING ERRCODE='23514';
      END IF;
    END;
    $$;
  `);
  pgm.sql(
    "DROP TRIGGER IF EXISTS content_policies_immutable_trigger ON content_policies"
  );
  pgm.sql("DROP FUNCTION IF EXISTS protect_content_policy_versions()");
  pgm.dropTable("content_image_cleanup_queue");
  pgm.dropTable("content_policies");
  pgm.dropTable("content_about");
  pgm.dropTable("content_homepage");
  pgm.dropTable("content_images");
}
