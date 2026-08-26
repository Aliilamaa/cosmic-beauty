import { randomUUID } from "node:crypto";

const TOP_LEVEL_CATEGORIES = [
  "Makeup",
  "Skincare",
  "Haircare",
  "Supplements",
  "Body Care",
];

function lifecycleColumns(pgm) {
  return {
    is_active: { type: "boolean", notNull: true, default: true },
    archived_at: { type: "timestamptz" },
    archived_by_user_id: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    version: { type: "integer", notNull: true, default: 1 },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    updated_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    created_by_user_id: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    updated_by_user_id: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
  };
}

function addLifecycleConstraints(pgm, table) {
  pgm.addConstraint(table, `${table}_archive_check`, {
    check:
      "(is_active AND archived_at IS NULL AND archived_by_user_id IS NULL) OR " +
      "(NOT is_active AND archived_at IS NOT NULL AND archived_by_user_id IS NOT NULL)",
  });
  pgm.addConstraint(table, `${table}_timestamps_check`, {
    check:
      "updated_at >= created_at AND (archived_at IS NULL OR archived_at >= created_at)",
  });
  pgm.addConstraint(table, `${table}_version_check`, {
    check: "version >= 1",
  });
}

export async function up(pgm) {
  pgm.createTable("catalog_categories", {
    id: { type: "uuid", primaryKey: true },
    name: { type: "varchar(160)", notNull: true },
    normalized_name: {
      type: "varchar(160)",
      notNull: true,
      expressionGenerated: "lower(btrim(name))",
    },
    parent_id: {
      type: "uuid",
      references: "catalog_categories",
      onDelete: "RESTRICT",
    },
    display_order: { type: "integer", notNull: true, default: 0 },
    ...lifecycleColumns(pgm),
  });
  pgm.addConstraint("catalog_categories", "catalog_categories_name_check", {
    check: "name = btrim(name) AND length(name) > 0",
  });
  pgm.addConstraint("catalog_categories", "catalog_categories_order_check", {
    check: "display_order >= 0",
  });
  addLifecycleConstraints(pgm, "catalog_categories");
  pgm.createIndex("catalog_categories", ["parent_id", "display_order"]);
  pgm.createIndex("catalog_categories", "is_active");
  pgm.sql(
    "CREATE UNIQUE INDEX catalog_categories_sibling_name_unique ON catalog_categories (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), normalized_name)"
  );

  pgm.createTable("catalog_brands", {
    id: { type: "uuid", primaryKey: true },
    name: { type: "varchar(160)", notNull: true },
    normalized_name: {
      type: "varchar(160)",
      notNull: true,
      expressionGenerated: "lower(btrim(name))",
    },
    ...lifecycleColumns(pgm),
  });
  pgm.addConstraint("catalog_brands", "catalog_brands_name_check", {
    check: "name = btrim(name) AND length(name) > 0",
  });
  addLifecycleConstraints(pgm, "catalog_brands");
  pgm.createIndex("catalog_brands", "is_active");
  pgm.addConstraint("catalog_brands", "catalog_brands_name_unique", {
    unique: "normalized_name",
  });

  pgm.sql(`
    CREATE FUNCTION validate_catalog_category() RETURNS trigger AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(2026082300);
      IF NEW.parent_id = NEW.id THEN
        RAISE EXCEPTION 'A category cannot be its own parent' USING ERRCODE = '23514';
      END IF;
      IF NEW.parent_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM catalog_categories WHERE id = NEW.parent_id AND parent_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'Categories support only one subcategory level' USING ERRCODE = '23514';
      END IF;
      IF NEW.parent_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM catalog_categories WHERE parent_id = NEW.id
      ) THEN
        RAISE EXCEPTION 'A category with subcategories cannot become a subcategory' USING ERRCODE = '23514';
      END IF;
      IF NEW.is_active AND NEW.parent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM catalog_categories WHERE id = NEW.parent_id AND is_active
      ) THEN
        RAISE EXCEPTION 'An active subcategory requires an active parent' USING ERRCODE = '23514';
      END IF;
      IF NOT NEW.is_active AND EXISTS (
        SELECT 1 FROM catalog_categories WHERE parent_id = NEW.id AND is_active
      ) THEN
        RAISE EXCEPTION 'Archive active subcategories first' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER catalog_category_integrity_trigger
      BEFORE INSERT OR UPDATE OF parent_id, is_active ON catalog_categories
      FOR EACH ROW EXECUTE FUNCTION validate_catalog_category();

    CREATE FUNCTION prevent_catalog_taxonomy_delete() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Catalog categories and brands are retained records' USING ERRCODE = '23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER catalog_categories_delete_trigger
      BEFORE DELETE ON catalog_categories FOR EACH ROW EXECUTE FUNCTION prevent_catalog_taxonomy_delete();
    CREATE TRIGGER catalog_brands_delete_trigger
      BEFORE DELETE ON catalog_brands FOR EACH ROW EXECUTE FUNCTION prevent_catalog_taxonomy_delete();
  `);

  for (const [displayOrder, name] of TOP_LEVEL_CATEGORIES.entries()) {
    pgm.sql(
      `INSERT INTO catalog_categories (id, name, display_order)
       VALUES ('${randomUUID()}', '${name.replaceAll("'", "''")}', ${displayOrder})`
    );
  }
}

export async function down(pgm) {
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_brands_delete_trigger ON catalog_brands"
  );
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_categories_delete_trigger ON catalog_categories"
  );
  pgm.sql("DROP FUNCTION IF EXISTS prevent_catalog_taxonomy_delete()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_category_integrity_trigger ON catalog_categories"
  );
  pgm.sql("DROP FUNCTION IF EXISTS validate_catalog_category()");
  pgm.dropTable("catalog_brands");
  pgm.dropTable("catalog_categories");
}
