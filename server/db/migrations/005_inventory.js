const INVENTORY_SOURCES = [
  "manual_adjustment",
  "reservation",
  "reservation_release",
  "dispatch",
  "failed_delivery_return",
  "refund_return",
];

const MANUAL_REASONS = [
  "new_stock_received",
  "damaged_item",
  "lost_item",
  "inventory_correction",
  "other",
];

export async function up(pgm) {
  pgm.createTable("inventory_levels", {
    variant_id: {
      type: "uuid",
      primaryKey: true,
      references: "product_variants",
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
  });
  pgm.addColumns("inventory_levels", {
    available_quantity: {
      type: "integer",
      expressionGenerated: "on_hand_quantity - reserved_quantity",
    },
  });
  pgm.addConstraint("inventory_levels", "inventory_levels_quantities_check", {
    check:
      "on_hand_quantity >= 0 AND reserved_quantity >= 0 AND reserved_quantity <= on_hand_quantity",
  });
  pgm.addConstraint("inventory_levels", "inventory_levels_version_check", {
    check: "version >= 1",
  });
  pgm.createIndex("inventory_levels", "available_quantity");

  pgm.createTable("inventory_history", {
    id: { type: "uuid", primaryKey: true },
    request_id: { type: "uuid", notNull: true, unique: true },
    variant_id: {
      type: "uuid",
      notNull: true,
      references: "product_variants",
      onDelete: "RESTRICT",
    },
    on_hand_before: { type: "integer", notNull: true },
    on_hand_change: { type: "integer", notNull: true },
    on_hand_after: { type: "integer", notNull: true },
    reserved_before: { type: "integer", notNull: true },
    reserved_change: { type: "integer", notNull: true, default: 0 },
    reserved_after: { type: "integer", notNull: true },
    available_before: { type: "integer", notNull: true },
    available_after: { type: "integer", notNull: true },
    source: { type: "varchar(40)", notNull: true },
    reason: { type: "varchar(80)" },
    note: { type: "varchar(500)" },
    source_reference_type: { type: "varchar(60)" },
    source_reference_id: { type: "varchar(200)" },
    actor_user_id: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    occurred_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint("inventory_history", "inventory_history_source_check", {
    check: `source IN (${INVENTORY_SOURCES.map((value) => `'${value}'`).join(", ")})`,
  });
  pgm.addConstraint("inventory_history", "inventory_history_math_check", {
    check:
      "on_hand_before >= 0 AND on_hand_after >= 0 AND reserved_before >= 0 AND reserved_after >= 0 AND " +
      "on_hand_after = on_hand_before + on_hand_change AND reserved_after = reserved_before + reserved_change AND " +
      "reserved_after <= on_hand_after AND available_before = on_hand_before - reserved_before AND " +
      "available_after = on_hand_after - reserved_after AND (on_hand_change <> 0 OR reserved_change <> 0)",
  });
  pgm.addConstraint("inventory_history", "inventory_history_reason_check", {
    check:
      `(reason IS NULL OR (reason = btrim(reason) AND length(reason) > 0)) AND ` +
      `(source <> 'manual_adjustment' OR (reason IS NOT NULL AND reason IN (${MANUAL_REASONS.map((value) => `'${value}'`).join(", ")})))`,
  });
  pgm.addConstraint(
    "inventory_history",
    "inventory_history_manual_direction_check",
    {
      check:
        "source <> 'manual_adjustment' OR " +
        "(reason = 'new_stock_received' AND on_hand_change > 0) OR " +
        "(reason IN ('damaged_item', 'lost_item') AND on_hand_change < 0) OR " +
        "(reason IN ('inventory_correction', 'other') AND on_hand_change <> 0)",
    }
  );
  pgm.addConstraint("inventory_history", "inventory_history_note_check", {
    check:
      "(note IS NULL OR (note = btrim(note) AND length(note) > 0)) AND " +
      "(source <> 'manual_adjustment' OR reason <> 'other' OR note IS NOT NULL)",
  });
  pgm.addConstraint("inventory_history", "inventory_history_reference_check", {
    check:
      "(source_reference_type IS NULL AND source_reference_id IS NULL) OR " +
      "(source_reference_type IS NOT NULL AND source_reference_id IS NOT NULL AND " +
      "source_reference_type = btrim(source_reference_type) AND length(source_reference_type) > 0 AND " +
      "source_reference_id = btrim(source_reference_id) AND length(source_reference_id) > 0)",
  });
  pgm.addConstraint("inventory_history", "inventory_history_actor_check", {
    check: "source <> 'manual_adjustment' OR actor_user_id IS NOT NULL",
  });
  pgm.createIndex("inventory_history", ["variant_id", "occurred_at", "id"], {
    name: "inventory_history_variant_cursor_index",
    method: "btree",
  });
  pgm.createIndex("inventory_history", [
    "source_reference_type",
    "source_reference_id",
  ]);
  pgm.createIndex("inventory_history", ["variant_id", "id"], {
    name: "inventory_history_variant_id_id_unique",
    unique: true,
  });
  pgm.addColumns("inventory_levels", {
    last_history_id: { type: "uuid" },
  });
  pgm.addConstraint(
    "inventory_levels",
    "inventory_levels_last_history_same_variant_fk",
    {
      foreignKeys: {
        columns: ["variant_id", "last_history_id"],
        references: "inventory_history(variant_id,id)",
        onDelete: "RESTRICT",
        onUpdate: "RESTRICT",
      },
    }
  );
  pgm.addConstraint(
    "inventory_levels",
    "inventory_levels_initial_history_check",
    {
      check:
        "last_history_id IS NOT NULL OR (on_hand_quantity = 0 AND reserved_quantity = 0)",
    }
  );

  pgm.sql(`
    CREATE FUNCTION prevent_inventory_history_changes() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Inventory history is immutable' USING ERRCODE = '23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_history_immutable_trigger
      BEFORE UPDATE OR DELETE ON inventory_history
      FOR EACH ROW EXECUTE FUNCTION prevent_inventory_history_changes();

    CREATE FUNCTION prevent_inventory_level_delete() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Inventory levels are retained records' USING ERRCODE = '23514';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_levels_delete_trigger
      BEFORE DELETE ON inventory_levels
      FOR EACH ROW EXECUTE FUNCTION prevent_inventory_level_delete();

    CREATE FUNCTION enforce_inventory_level_history_link() RETURNS trigger AS $$
    DECLARE
      movement inventory_history%ROWTYPE;
      quantity_changed boolean;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.last_history_id IS NULL THEN
          IF NEW.on_hand_quantity <> 0 OR NEW.reserved_quantity <> 0 THEN
            RAISE EXCEPTION 'Nonzero inventory requires matching history' USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END IF;
        SELECT * INTO movement FROM inventory_history
          WHERE id = NEW.last_history_id AND variant_id = NEW.variant_id;
        IF NOT FOUND OR movement.on_hand_after <> NEW.on_hand_quantity
          OR movement.reserved_after <> NEW.reserved_quantity
          OR movement.available_after <> NEW.on_hand_quantity - NEW.reserved_quantity THEN
          RAISE EXCEPTION 'Inventory insertion does not match its history snapshot' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      quantity_changed := NEW.on_hand_quantity IS DISTINCT FROM OLD.on_hand_quantity
        OR NEW.reserved_quantity IS DISTINCT FROM OLD.reserved_quantity;
      IF NOT quantity_changed THEN
        IF NEW.last_history_id IS DISTINCT FROM OLD.last_history_id THEN
          RAISE EXCEPTION 'Inventory history link cannot change without quantities' USING ERRCODE = '23514';
        END IF;
        IF NEW.version IS DISTINCT FROM OLD.version THEN
          RAISE EXCEPTION 'Inventory version cannot change without quantities' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.last_history_id IS NULL
        OR NEW.last_history_id IS NOT DISTINCT FROM OLD.last_history_id THEN
        RAISE EXCEPTION 'Inventory quantity updates require new matching history' USING ERRCODE = '23514';
      END IF;
      IF NEW.version <> OLD.version + 1 THEN
        RAISE EXCEPTION 'Inventory quantity updates must advance version once' USING ERRCODE = '23514';
      END IF;
      SELECT * INTO movement FROM inventory_history
        WHERE id = NEW.last_history_id AND variant_id = NEW.variant_id;
      IF NOT FOUND
        OR movement.on_hand_before <> OLD.on_hand_quantity
        OR movement.on_hand_change <> NEW.on_hand_quantity - OLD.on_hand_quantity
        OR movement.on_hand_after <> NEW.on_hand_quantity
        OR movement.reserved_before <> OLD.reserved_quantity
        OR movement.reserved_change <> NEW.reserved_quantity - OLD.reserved_quantity
        OR movement.reserved_after <> NEW.reserved_quantity
        OR movement.available_before <> OLD.on_hand_quantity - OLD.reserved_quantity
        OR movement.available_after <> NEW.on_hand_quantity - NEW.reserved_quantity THEN
        RAISE EXCEPTION 'Inventory quantity update does not match its history snapshots' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER inventory_levels_history_link_trigger
      BEFORE INSERT OR UPDATE ON inventory_levels
      FOR EACH ROW EXECUTE FUNCTION enforce_inventory_level_history_link();

    CREATE FUNCTION ensure_variant_inventory() RETURNS trigger AS $$
    BEGIN
      INSERT INTO inventory_levels (variant_id, updated_by_user_id)
      VALUES (NEW.id, NEW.created_by_user_id)
      ON CONFLICT DO NOTHING;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_variant_inventory_trigger
      AFTER INSERT ON product_variants FOR EACH ROW EXECUTE FUNCTION ensure_variant_inventory();
    INSERT INTO inventory_levels (variant_id, updated_by_user_id)
      SELECT id, created_by_user_id FROM product_variants ON CONFLICT DO NOTHING;

    CREATE FUNCTION prevent_variant_sku_history_change() RETURNS trigger AS $$
    BEGIN
      IF NEW.sku IS DISTINCT FROM OLD.sku AND EXISTS (
        SELECT 1 FROM inventory_history WHERE variant_id = OLD.id
      ) THEN
        RAISE EXCEPTION 'A SKU with inventory history cannot be changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER product_variant_sku_history_trigger
      BEFORE UPDATE OF sku ON product_variants
      FOR EACH ROW EXECUTE FUNCTION prevent_variant_sku_history_change();
  `);
}

export async function down(pgm) {
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_variant_sku_history_trigger ON product_variants"
  );
  pgm.sql("DROP FUNCTION IF EXISTS prevent_variant_sku_history_change()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS product_variant_inventory_trigger ON product_variants"
  );
  pgm.sql("DROP FUNCTION IF EXISTS ensure_variant_inventory()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS inventory_levels_delete_trigger ON inventory_levels"
  );
  pgm.sql("DROP FUNCTION IF EXISTS prevent_inventory_level_delete()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS inventory_levels_history_link_trigger ON inventory_levels"
  );
  pgm.sql("DROP FUNCTION IF EXISTS enforce_inventory_level_history_link()");
  pgm.dropConstraint(
    "inventory_levels",
    "inventory_levels_last_history_same_variant_fk"
  );
  pgm.dropConstraint(
    "inventory_levels",
    "inventory_levels_initial_history_check"
  );
  pgm.dropColumn("inventory_levels", "last_history_id");
  pgm.dropIndex("inventory_history", ["variant_id", "id"], {
    name: "inventory_history_variant_id_id_unique",
  });
  pgm.sql(
    "DROP TRIGGER IF EXISTS inventory_history_immutable_trigger ON inventory_history"
  );
  pgm.sql("DROP FUNCTION IF EXISTS prevent_inventory_history_changes()");
  pgm.dropTable("inventory_history");
  pgm.dropTable("inventory_levels");
}
