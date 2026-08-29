export async function up(pgm) {
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_categories_delete_trigger ON catalog_categories"
  );
  pgm.sql(
    "DROP TRIGGER IF EXISTS catalog_brands_delete_trigger ON catalog_brands"
  );
  pgm.sql("DROP FUNCTION IF EXISTS prevent_catalog_taxonomy_delete()");
}

export async function down(pgm) {
  pgm.sql(`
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
}
