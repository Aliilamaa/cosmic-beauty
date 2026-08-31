const PRE_ORDER_INVENTORY_SOURCES =
  "'manual_adjustment','reservation','reservation_release','dispatch','failed_delivery_return','refund_return','catalog_deletion','catalog_mode_transfer'";
const ORDER_INVENTORY_SOURCES = `${PRE_ORDER_INVENTORY_SOURCES},'order_placement','order_denial_return'`;

export async function up(pgm) {
  pgm.dropConstraint("email_deliveries", "email_deliveries_message_type_check");
  pgm.addConstraint("email_deliveries", "email_deliveries_message_type_check", {
    check:
      "message_type IN ('admin_account_setup','admin_password_reset','customer_order_placed','customer_order_cancelled','customer_refund_completed','internal_new_order','order_confirmation')",
  });
  pgm.createTable("orders", {
    id: { type: "uuid", primaryKey: true },
    tracking_id: { type: "varchar(23)", notNull: true, unique: true },
    idempotency_key: { type: "uuid", notNull: true, unique: true },
    request_fingerprint: { type: "char(64)", notNull: true },
    status: { type: "varchar(30)", notNull: true, default: "placed" },
    payment_method: { type: "varchar(30)", notNull: true },
    payment_status: { type: "varchar(30)", notNull: true, default: "pending" },
    payment_external_reference: { type: "varchar(160)" },
    inventory_status: {
      type: "varchar(30)",
      notNull: true,
      default: "deducted",
    },
    currency: { type: "char(3)", notNull: true, default: "USD" },
    customer_name: { type: "varchar(120)", notNull: true },
    customer_phone: { type: "varchar(8)", notNull: true },
    customer_email: { type: "varchar(254)", notNull: true },
    delivery_address: { type: "varchar(500)", notNull: true },
    delivery_area_text: { type: "varchar(120)", notNull: true },
    delivery_notes: { type: "varchar(500)" },
    delivery_area: { type: "varchar(30)", notNull: true },
    delivery_fee_cents: { type: "integer", notNull: true },
    subtotal_cents: { type: "bigint", notNull: true },
    total_cents: { type: "bigint", notNull: true },
    placed_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    updated_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    paid_at: { type: "timestamptz" },
    denied_at: { type: "timestamptz" },
    delivered_at: { type: "timestamptz" },
    inventory_restocked_at: { type: "timestamptz" },
    version: { type: "integer", notNull: true, default: 1 },
  });
  pgm.addConstraint("orders", "orders_tracking_id_check", {
    check: "tracking_id~'^CB-[0-9A-HJKMNP-TV-Z]{20}$'",
  });
  pgm.addConstraint("orders", "orders_fingerprint_check", {
    check: "request_fingerprint~'^[0-9a-f]{64}$'",
  });
  pgm.addConstraint("orders", "orders_status_check", {
    check:
      "status IN ('placed','confirmed','out_for_delivery','delivered','denied','refunded')",
  });
  pgm.addConstraint("orders", "orders_payment_check", {
    check:
      "payment_method IN ('cash_on_delivery','whish') AND payment_status IN ('pending','paid','failed','refunded')",
  });
  pgm.addConstraint("orders", "orders_inventory_status_check", {
    check: "inventory_status IN ('deducted','consumed','restocked')",
  });
  pgm.addConstraint("orders", "orders_money_check", {
    check:
      "currency='USD' AND delivery_fee_cents>=0 AND subtotal_cents>0 AND total_cents=subtotal_cents+delivery_fee_cents AND total_cents<=9007199254740991",
  });
  pgm.addConstraint("orders", "orders_text_check", {
    check:
      "customer_name=btrim(customer_name) AND customer_email=lower(btrim(customer_email)) AND delivery_address=btrim(delivery_address) AND delivery_area_text=btrim(delivery_area_text) AND (delivery_notes IS NULL OR delivery_notes=btrim(delivery_notes))",
  });
  pgm.addConstraint("orders", "orders_state_timestamps_check", {
    check:
      "version>=1 AND updated_at>=placed_at AND (paid_at IS NULL OR paid_at>=placed_at) AND (denied_at IS NULL OR denied_at>=placed_at) AND (delivered_at IS NULL OR delivered_at>=placed_at) AND (inventory_restocked_at IS NULL OR inventory_restocked_at>=placed_at)",
  });
  pgm.createIndex("orders", ["placed_at", "id"]);
  pgm.createIndex("orders", ["status", "placed_at"]);
  pgm.createIndex("orders", ["payment_status", "placed_at"]);
  pgm.createIndex("orders", "customer_phone");
  pgm.createIndex("orders", "customer_email");
  pgm.createIndex("orders", ["payment_method", "payment_external_reference"], {
    unique: true,
    where: "payment_external_reference IS NOT NULL",
  });

  pgm.createTable("order_items", {
    id: { type: "uuid", primaryKey: true },
    order_id: {
      type: "uuid",
      notNull: true,
      references: "orders",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    display_order: { type: "integer", notNull: true },
    product_id: {
      type: "uuid",
      references: "catalog_products",
      onDelete: "SET NULL",
      onUpdate: "RESTRICT",
    },
    variant_id: {
      type: "uuid",
      references: "product_variants",
      onDelete: "SET NULL",
      onUpdate: "RESTRICT",
    },
    product_name_snapshot: { type: "varchar(200)", notNull: true },
    sellable_mode_snapshot: { type: "varchar(20)", notNull: true },
    set_type_snapshot: { type: "varchar(20)", notNull: true },
    sku_snapshot: { type: "varchar(64)", notNull: true },
    selected_options_snapshot: {
      type: "jsonb",
      notNull: true,
      default: pgm.func("'[]'::jsonb"),
    },
    regular_price_cents: { type: "integer", notNull: true },
    sale_price_cents: { type: "integer" },
    unit_price_cents: { type: "integer", notNull: true },
    quantity: { type: "integer", notNull: true },
    line_total_cents: { type: "bigint", notNull: true },
  });
  pgm.addConstraint("order_items", "order_items_order_position_key", {
    unique: ["order_id", "display_order"],
  });
  pgm.addConstraint("order_items", "order_items_snapshot_check", {
    check:
      "sellable_mode_snapshot IN ('simple','configurable') AND set_type_snapshot IN ('none','ready','custom') AND jsonb_typeof(selected_options_snapshot)='array'",
  });
  pgm.addConstraint("order_items", "order_items_money_check", {
    check:
      "regular_price_cents>0 AND (sale_price_cents IS NULL OR (sale_price_cents>0 AND sale_price_cents<regular_price_cents)) AND unit_price_cents=COALESCE(sale_price_cents,regular_price_cents) AND quantity BETWEEN 1 AND 99 AND line_total_cents=unit_price_cents::bigint*quantity AND line_total_cents<=9007199254740991",
  });
  pgm.createIndex("order_items", "order_id");
  pgm.createIndex("order_items", "product_id");
  pgm.createIndex("order_items", "variant_id");

  pgm.createTable("order_item_components", {
    id: { type: "uuid", primaryKey: true },
    order_item_id: {
      type: "uuid",
      notNull: true,
      references: "order_items",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    display_order: { type: "integer", notNull: true },
    product_id: {
      type: "uuid",
      references: "catalog_products",
      onDelete: "SET NULL",
      onUpdate: "RESTRICT",
    },
    variant_id: {
      type: "uuid",
      references: "product_variants",
      onDelete: "SET NULL",
      onUpdate: "RESTRICT",
    },
    product_name_snapshot: { type: "varchar(200)", notNull: true },
    sku_snapshot: { type: "varchar(64)", notNull: true },
    selected_options_snapshot: {
      type: "jsonb",
      notNull: true,
      default: pgm.func("'[]'::jsonb"),
    },
    required_quantity_per_set: { type: "integer", notNull: true },
    total_quantity: { type: "integer", notNull: true },
  });
  pgm.addConstraint(
    "order_item_components",
    "order_item_components_position_key",
    { unique: ["order_item_id", "display_order"] }
  );
  pgm.addConstraint(
    "order_item_components",
    "order_item_components_quantity_check",
    {
      check:
        "jsonb_typeof(selected_options_snapshot)='array' AND required_quantity_per_set>0 AND total_quantity>0",
    }
  );
  pgm.createIndex("order_item_components", "order_item_id");

  pgm.createTable("order_inventory_allocations", {
    id: { type: "uuid", primaryKey: true },
    order_id: {
      type: "uuid",
      notNull: true,
      references: "orders",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    product_id: {
      type: "uuid",
      references: "catalog_products",
      onDelete: "SET NULL",
      onUpdate: "RESTRICT",
    },
    variant_id: {
      type: "uuid",
      references: "product_variants",
      onDelete: "SET NULL",
      onUpdate: "RESTRICT",
    },
    sellable_kind_snapshot: { type: "varchar(20)", notNull: true },
    product_name_snapshot: { type: "varchar(200)", notNull: true },
    sku_snapshot: { type: "varchar(64)", notNull: true },
    quantity: { type: "integer", notNull: true },
    state: { type: "varchar(20)", notNull: true, default: "deducted" },
    placement_history_id: {
      type: "uuid",
      notNull: true,
      references: "inventory_history",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    reversal_history_id: {
      type: "uuid",
      references: "inventory_history",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    updated_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint(
    "order_inventory_allocations",
    "order_inventory_allocations_owner_check",
    {
      check:
        "NOT (product_id IS NOT NULL AND variant_id IS NOT NULL) AND sellable_kind_snapshot IN ('simple','variant')",
    }
  );
  pgm.addConstraint(
    "order_inventory_allocations",
    "order_inventory_allocations_state_check",
    {
      check:
        "quantity>0 AND state IN ('deducted','consumed','restocked') AND ((state='restocked')=(reversal_history_id IS NOT NULL))",
    }
  );
  pgm.createIndex("order_inventory_allocations", ["order_id", "state"]);
  pgm.createIndex("order_inventory_allocations", "product_id");
  pgm.createIndex("order_inventory_allocations", "variant_id");

  pgm.createTable("order_status_history", {
    id: { type: "uuid", primaryKey: true },
    order_id: {
      type: "uuid",
      notNull: true,
      references: "orders",
      onDelete: "RESTRICT",
      onUpdate: "RESTRICT",
    },
    event_type: { type: "varchar(30)", notNull: true },
    from_value: { type: "varchar(30)" },
    to_value: { type: "varchar(30)", notNull: true },
    reason: { type: "varchar(500)" },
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
  pgm.addConstraint("order_status_history", "order_status_history_type_check", {
    check:
      "event_type IN ('order_status','payment_status') AND to_value=btrim(to_value) AND (from_value IS NULL OR from_value=btrim(from_value)) AND (reason IS NULL OR (reason=btrim(reason) AND length(reason)>0))",
  });
  pgm.createIndex("order_status_history", ["order_id", "occurred_at", "id"]);

  pgm.dropConstraint("inventory_history", "inventory_history_source_check");
  pgm.addConstraint("inventory_history", "inventory_history_source_check", {
    check: `source IN (${ORDER_INVENTORY_SOURCES})`,
  });
  pgm.addConstraint("inventory_history", "inventory_history_order_check", {
    check:
      "source NOT IN ('order_placement','order_denial_return') OR (source_reference_type='order' AND source_reference_id IS NOT NULL AND reserved_change=0 AND ((source='order_placement' AND on_hand_change<0) OR (source='order_denial_return' AND on_hand_change>0 AND actor_user_id IS NOT NULL)))",
  });

  pgm.dropConstraint("auth_rate_limits", "auth_rate_limits_scope_check");
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_scope_check", {
    check:
      "scope IN ('email','email_source','username','username_source','client_ip','order_email','order_phone','order_source')",
  });

  pgm.sql(`
    CREATE FUNCTION prevent_order_record_changes() RETURNS trigger AS $$
    BEGIN
      IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Orders are retained business records' USING ERRCODE='23514'; END IF;
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tracking_id IS DISTINCT FROM OLD.tracking_id OR
         NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint OR
         NEW.currency IS DISTINCT FROM OLD.currency OR NEW.customer_name IS DISTINCT FROM OLD.customer_name OR
         NEW.customer_phone IS DISTINCT FROM OLD.customer_phone OR NEW.customer_email IS DISTINCT FROM OLD.customer_email OR
         NEW.delivery_address IS DISTINCT FROM OLD.delivery_address OR NEW.delivery_area_text IS DISTINCT FROM OLD.delivery_area_text OR
         NEW.delivery_notes IS DISTINCT FROM OLD.delivery_notes OR NEW.delivery_area IS DISTINCT FROM OLD.delivery_area OR
         NEW.delivery_fee_cents IS DISTINCT FROM OLD.delivery_fee_cents OR NEW.subtotal_cents IS DISTINCT FROM OLD.subtotal_cents OR
         NEW.total_cents IS DISTINCT FROM OLD.total_cents OR NEW.payment_method IS DISTINCT FROM OLD.payment_method OR
         NEW.placed_at IS DISTINCT FROM OLD.placed_at THEN
        RAISE EXCEPTION 'Order purchase snapshots are immutable' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER orders_retained_trigger BEFORE UPDATE OR DELETE ON orders
      FOR EACH ROW EXECUTE FUNCTION prevent_order_record_changes();

    CREATE FUNCTION prevent_order_child_changes() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'Order history is immutable' USING ERRCODE='23514'; END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER order_items_immutable_trigger BEFORE UPDATE OR DELETE ON order_items
      FOR EACH ROW EXECUTE FUNCTION prevent_order_child_changes();
    CREATE TRIGGER order_item_components_immutable_trigger BEFORE UPDATE OR DELETE ON order_item_components
      FOR EACH ROW EXECUTE FUNCTION prevent_order_child_changes();
    CREATE TRIGGER order_status_history_immutable_trigger BEFORE UPDATE OR DELETE ON order_status_history
      FOR EACH ROW EXECUTE FUNCTION prevent_order_child_changes();

    CREATE FUNCTION protect_open_order_catalog_owner() RETURNS trigger AS $$
    BEGIN
      IF (TG_TABLE_NAME='catalog_products' AND EXISTS(SELECT 1 FROM order_inventory_allocations WHERE product_id=OLD.id AND state='deducted')) OR
         (TG_TABLE_NAME='product_variants' AND EXISTS(SELECT 1 FROM order_inventory_allocations WHERE variant_id=OLD.id AND state='deducted')) THEN
        RAISE EXCEPTION 'Open Order inventory must be resolved before catalog deletion' USING ERRCODE='23514';
      END IF;
      RETURN OLD;
    END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER catalog_products_open_order_trigger BEFORE DELETE ON catalog_products
      FOR EACH ROW EXECUTE FUNCTION protect_open_order_catalog_owner();
    CREATE TRIGGER product_variants_open_order_trigger BEFORE DELETE ON product_variants
      FOR EACH ROW EXECUTE FUNCTION protect_open_order_catalog_owner();
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM orders) OR EXISTS(SELECT 1 FROM inventory_history WHERE source IN ('order_placement','order_denial_return')) THEN
        RAISE EXCEPTION 'Migration 014 rollback would lose Order history' USING ERRCODE='23514';
      END IF;
    END; $$;
    DROP TRIGGER product_variants_open_order_trigger ON product_variants;
    DROP TRIGGER catalog_products_open_order_trigger ON catalog_products;
    DROP FUNCTION protect_open_order_catalog_owner();
    DROP TRIGGER order_status_history_immutable_trigger ON order_status_history;
    DROP TRIGGER order_item_components_immutable_trigger ON order_item_components;
    DROP TRIGGER order_items_immutable_trigger ON order_items;
    DROP FUNCTION prevent_order_child_changes();
    DROP TRIGGER orders_retained_trigger ON orders;
    DROP FUNCTION prevent_order_record_changes();
  `);
  pgm.dropConstraint("auth_rate_limits", "auth_rate_limits_scope_check");
  pgm.sql(
    "DELETE FROM auth_rate_limits WHERE scope IN ('order_email','order_phone','order_source')"
  );
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_scope_check", {
    check:
      "scope IN ('email','email_source','username','username_source','client_ip')",
  });
  pgm.dropConstraint("email_deliveries", "email_deliveries_message_type_check");
  pgm.addConstraint("email_deliveries", "email_deliveries_message_type_check", {
    check:
      "message_type IN ('admin_account_setup','admin_password_reset','customer_order_placed','customer_order_cancelled','customer_refund_completed','internal_new_order')",
  });
  pgm.dropConstraint("inventory_history", "inventory_history_order_check");
  pgm.dropConstraint("inventory_history", "inventory_history_source_check");
  pgm.addConstraint("inventory_history", "inventory_history_source_check", {
    check: `source IN (${PRE_ORDER_INVENTORY_SOURCES})`,
  });
  pgm.dropTable("order_status_history");
  pgm.dropTable("order_inventory_allocations");
  pgm.dropTable("order_item_components");
  pgm.dropTable("order_items");
  pgm.dropTable("orders");
}
