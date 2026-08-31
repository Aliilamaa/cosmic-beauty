const PRE_TRACK_ORDER_SCOPES =
  "'email','email_source','username','username_source','client_ip','order_email','order_phone','order_source'";
const TRACK_ORDER_SCOPES = `${PRE_TRACK_ORDER_SCOPES},'track_order_source','track_order_target'`;

export async function up(pgm) {
  pgm.createTable("transactions", {
    id: { type: "uuid", primaryKey: true },
    order_id: {
      type: "uuid",
      notNull: true,
      references: "orders",
      onDelete: "RESTRICT",
    },
    order_tracking_id_snapshot: { type: "varchar(23)", notNull: true },
    type: { type: "varchar(30)", notNull: true },
    payment_method: { type: "varchar(30)", notNull: true },
    amount_cents: { type: "integer", notNull: true },
    subtotal_cents: { type: "integer", notNull: true },
    delivery_fee_cents: { type: "integer", notNull: true },
    currency: { type: "char(3)", notNull: true, default: "USD" },
    source: { type: "varchar(40)", notNull: true },
    external_reference: { type: "varchar(160)" },
    related_transaction_id: {
      type: "uuid",
      references: "transactions",
      onDelete: "RESTRICT",
    },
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
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });

  pgm.addConstraint("transactions", "transactions_type_check", {
    check: "type IN ('payment','refund')",
  });
  pgm.addConstraint("transactions", "transactions_method_check", {
    check: "payment_method IN ('cash_on_delivery','whish')",
  });
  pgm.addConstraint("transactions", "transactions_money_check", {
    check:
      "amount_cents>0 AND subtotal_cents>=0 AND delivery_fee_cents>=0 AND amount_cents=subtotal_cents+delivery_fee_cents",
  });
  pgm.addConstraint("transactions", "transactions_currency_check", {
    check: "currency='USD'",
  });
  pgm.addConstraint("transactions", "transactions_tracking_snapshot_check", {
    check: "order_tracking_id_snapshot~'^CB-[0-9A-HJKMNP-TV-Z]{20}$'",
  });
  pgm.addConstraint("transactions", "transactions_source_check", {
    check: "source=btrim(source) AND length(source)>0",
  });
  // A refund must always point at the payment it reverses; a payment never may.
  pgm.addConstraint("transactions", "transactions_refund_link_check", {
    check: "(type='refund')=(related_transaction_id IS NOT NULL)",
  });
  pgm.addConstraint("transactions", "transactions_external_reference_check", {
    check:
      "external_reference IS NULL OR (external_reference=btrim(external_reference) AND length(external_reference)>0)",
  });

  // The anti-duplicate guarantee: one Order can never receive a second payment
  // event, regardless of double clicks, retries, or concurrent Admin requests.
  pgm.createIndex("transactions", "order_id", {
    name: "transactions_one_payment_per_order",
    unique: true,
    where: "type='payment'",
  });
  pgm.createIndex("transactions", "external_reference", {
    unique: true,
    where: "external_reference IS NOT NULL",
  });
  pgm.createIndex("transactions", "order_id");
  pgm.createIndex("transactions", "occurred_at");
  pgm.createIndex("transactions", ["type", "occurred_at"]);
  pgm.createIndex("transactions", ["payment_method", "occurred_at"]);
  pgm.createIndex("transactions", "order_tracking_id_snapshot");

  // Financial history is append-only. Corrections must be represented by new
  // events (a refund referencing its original), never by rewriting a record.
  pgm.sql(`
    CREATE FUNCTION prevent_transaction_changes() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'Transactions are immutable' USING ERRCODE='23514'; END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER transactions_immutable_trigger
      BEFORE UPDATE OR DELETE ON transactions
      FOR EACH ROW EXECUTE FUNCTION prevent_transaction_changes();
  `);

  pgm.dropConstraint("auth_rate_limits", "auth_rate_limits_scope_check");
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_scope_check", {
    check: `scope IN (${TRACK_ORDER_SCOPES})`,
  });
}

export async function down(pgm) {
  // Durable financial history must never be dropped by a rollback. This guard
  // is deliberately separate from the runtime immutability trigger: the trigger
  // stops rows being rewritten, this stops the ledger being removed wholesale.
  pgm.sql(`
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM transactions) THEN
        RAISE EXCEPTION 'Migration 015 rollback would delete financial Transaction history'
          USING ERRCODE='23514';
      END IF;
    END; $$;
    DROP TRIGGER transactions_immutable_trigger ON transactions;
    DROP FUNCTION prevent_transaction_changes();
  `);
  pgm.dropTable("transactions");
  pgm.dropConstraint("auth_rate_limits", "auth_rate_limits_scope_check");
  pgm.sql(
    "DELETE FROM auth_rate_limits WHERE scope IN ('track_order_source','track_order_target')"
  );
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_scope_check", {
    check: `scope IN (${PRE_TRACK_ORDER_SCOPES})`,
  });
}
