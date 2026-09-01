// The two-level limit lived entirely in validate_catalog_category(), created by
// migration 003. This migration replaces that function body. No table, column,
// index or row is touched, and no taxonomy data is transformed: the adjacency
// list was always structurally recursive.
export async function up(pgm) {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION validate_catalog_category() RETURNS trigger AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(2026082300);
      IF NEW.parent_id = NEW.id THEN
        RAISE EXCEPTION 'A category cannot be its own parent' USING ERRCODE = '23514';
      END IF;
      -- Authoritative cycle prevention, replacing the two rules that imposed the
      -- old one-subcategory-level model. Walking the moved category's own
      -- subtree is the general form of what those rules approximated at depth 2.
      -- A plain UNION -- never the ALL variant -- makes the walk terminate even
      -- on corrupt data, without a depth cap that could silently truncate a
      -- legitimate tree.
      -- The advisory lock above serialises concurrent reparenting, so two moves
      -- cannot interleave into a cycle that neither sees on its own.
      IF NEW.parent_id IS NOT NULL AND EXISTS (
        WITH RECURSIVE subtree AS (
          SELECT id FROM catalog_categories WHERE id = NEW.id
          UNION
          SELECT child.id FROM catalog_categories child
            JOIN subtree ON child.parent_id = subtree.id
        )
        SELECT 1 FROM subtree WHERE id = NEW.parent_id
      ) THEN
        RAISE EXCEPTION 'A category cannot move beneath its own subcategory' USING ERRCODE = '23514';
      END IF;
      -- Unchanged from 003. These two rules maintain the invariant that an
      -- active category's parent is active, which by induction keeps the whole
      -- ancestor chain active at any depth -- which is why the product
      -- activation checks in 004, 011 and 012 remain correct untouched.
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
  `);
}

export async function down(pgm) {
  // The legacy function only validates rows it touches, so restoring it while
  // deeper trees exist would leave permanently invalid taxonomy that no longer
  // round-trips through the UI. Refusing is the only honest option: this never
  // flattens, reparents, or deletes categories.
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS (
        SELECT 1 FROM catalog_categories child
          JOIN catalog_categories parent ON parent.id = child.parent_id
         WHERE parent.parent_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'Migration 019 rollback would leave categories nested deeper than the legacy one-subcategory model'
          USING ERRCODE = '23514';
      END IF;
    END; $$;
  `);
  pgm.sql(`
    CREATE OR REPLACE FUNCTION validate_catalog_category() RETURNS trigger AS $$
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
  `);
}
