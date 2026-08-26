const MESSAGE_TYPES = [
  "admin_account_setup",
  "admin_password_reset",
  "customer_order_placed",
  "customer_order_cancelled",
  "customer_refund_completed",
  "internal_new_order",
];

const DELIVERY_STATES = [
  "pending",
  "processing",
  "retry_wait",
  "accepted",
  "delivered",
  "failed",
  "bounced",
  "complained",
  "suppressed",
];

const WEBHOOK_EVENTS = [
  "email.sent",
  "email.delivered",
  "email.delivery_delayed",
  "email.failed",
  "email.bounced",
  "email.complained",
  "email.suppressed",
];

function quoted(values) {
  return values.map((value) => `'${value}'`).join(", ");
}

export async function up(pgm) {
  pgm.createTable("email_deliveries", {
    id: { type: "uuid", primaryKey: true },
    message_type: { type: "varchar(50)", notNull: true },
    template_key: { type: "varchar(80)", notNull: true },
    recipient_fingerprint: { type: "char(64)", notNull: true },
    payload_ciphertext: { type: "bytea" },
    payload_iv: { type: "bytea" },
    payload_auth_tag: { type: "bytea" },
    payload_version: { type: "smallint", notNull: true, default: 1 },
    admin_user_id: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    password_token_id: {
      type: "uuid",
      unique: true,
      references: "admin_password_tokens",
      onDelete: "RESTRICT",
    },
    source_reference_type: { type: "varchar(50)" },
    source_reference_id: { type: "text" },
    deduplication_key: { type: "char(64)", notNull: true, unique: true },
    idempotency_key: { type: "varchar(256)", notNull: true, unique: true },
    state: { type: "varchar(30)", notNull: true, default: "pending" },
    attempt_count: { type: "smallint", notNull: true, default: 0 },
    next_attempt_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    lease_expires_at: { type: "timestamptz" },
    lease_token: { type: "uuid" },
    provider_message_id: { type: "varchar(120)", unique: true },
    provider_state_rank: { type: "smallint", notNull: true, default: 0 },
    provider_event_at: { type: "timestamptz" },
    last_error_category: { type: "varchar(40)" },
    last_error_code: { type: "varchar(80)" },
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
    accepted_at: { type: "timestamptz" },
    delivered_at: { type: "timestamptz" },
    terminal_at: { type: "timestamptz" },
  });

  pgm.addConstraint("email_deliveries", "email_deliveries_message_type_check", {
    check: `message_type IN (${quoted(MESSAGE_TYPES)})`,
  });
  pgm.addConstraint("email_deliveries", "email_deliveries_state_check", {
    check: `state IN (${quoted(DELIVERY_STATES)})`,
  });
  pgm.addConstraint("email_deliveries", "email_deliveries_attempt_check", {
    check: "attempt_count BETWEEN 0 AND 6",
  });
  pgm.addConstraint("email_deliveries", "email_deliveries_reference_check", {
    check: "(source_reference_type IS NULL) = (source_reference_id IS NULL)",
  });
  pgm.addConstraint("email_deliveries", "email_deliveries_payload_check", {
    check: `
      (
        state IN ('pending', 'processing', 'retry_wait')
        AND payload_ciphertext IS NOT NULL
        AND octet_length(payload_iv) = 12
        AND octet_length(payload_auth_tag) = 16
      ) OR (
        state IN ('accepted', 'delivered', 'failed', 'bounced', 'complained', 'suppressed')
        AND payload_ciphertext IS NULL
        AND payload_iv IS NULL
        AND payload_auth_tag IS NULL
      )
    `,
  });
  pgm.addConstraint("email_deliveries", "email_deliveries_lease_check", {
    check:
      "(state = 'processing' AND lease_expires_at IS NOT NULL AND lease_token IS NOT NULL) OR " +
      "(state <> 'processing' AND lease_expires_at IS NULL AND lease_token IS NULL)",
  });
  pgm.addConstraint("email_deliveries", "email_deliveries_timestamps_check", {
    check: `
      updated_at >= created_at
      AND next_attempt_at >= created_at
      AND (accepted_at IS NULL OR accepted_at >= created_at)
      AND (delivered_at IS NULL OR delivered_at >= created_at)
      AND (terminal_at IS NULL OR terminal_at >= created_at)
      AND (delivered_at IS NULL OR accepted_at IS NOT NULL)
      AND (state NOT IN ('accepted', 'delivered') OR accepted_at IS NOT NULL)
      AND (state <> 'delivered' OR delivered_at IS NOT NULL)
      AND (state NOT IN ('failed', 'bounced', 'complained', 'suppressed') OR terminal_at IS NOT NULL)
      AND (state NOT IN ('accepted', 'delivered', 'bounced', 'complained', 'suppressed')
        OR provider_message_id IS NOT NULL)
      AND (provider_state_rank = 0 OR (provider_message_id IS NOT NULL AND accepted_at IS NOT NULL))
    `,
  });
  pgm.addConstraint(
    "email_deliveries",
    "email_deliveries_provider_rank_check",
    {
      check: "provider_state_rank BETWEEN 0 AND 5",
    }
  );

  pgm.createIndex("email_deliveries", ["state", "next_attempt_at"]);
  pgm.createIndex("email_deliveries", "lease_expires_at", {
    where: "state = 'processing'",
  });
  pgm.createIndex("email_deliveries", [
    "source_reference_type",
    "source_reference_id",
  ]);
  pgm.createIndex("email_deliveries", "admin_user_id");
  pgm.createIndex("email_deliveries", "terminal_at", {
    where: "terminal_at IS NOT NULL",
  });

  pgm.createTable("email_delivery_attempts", {
    id: { type: "uuid", primaryKey: true },
    delivery_id: {
      type: "uuid",
      notNull: true,
      references: "email_deliveries",
      onDelete: "CASCADE",
    },
    attempt_number: { type: "smallint", notNull: true },
    outcome: { type: "varchar(30)", notNull: true },
    error_category: { type: "varchar(40)" },
    error_code: { type: "varchar(80)" },
    started_at: { type: "timestamptz", notNull: true },
    finished_at: { type: "timestamptz", notNull: true },
  });
  pgm.addConstraint(
    "email_delivery_attempts",
    "email_delivery_attempts_number_key",
    { unique: ["delivery_id", "attempt_number"] }
  );
  pgm.addConstraint(
    "email_delivery_attempts",
    "email_delivery_attempts_error_check",
    {
      check:
        "(outcome = 'accepted' AND error_category IS NULL AND error_code IS NULL) OR " +
        "(outcome <> 'accepted' AND error_category IS NOT NULL)",
    }
  );
  pgm.addConstraint(
    "email_delivery_attempts",
    "email_delivery_attempts_outcome_check",
    {
      check:
        "outcome IN ('accepted', 'transient_failure', 'permanent_failure')",
    }
  );
  pgm.addConstraint(
    "email_delivery_attempts",
    "email_delivery_attempts_timestamps_check",
    {
      check: "attempt_number BETWEEN 1 AND 6 AND finished_at >= started_at",
    }
  );
  pgm.createIndex("email_delivery_attempts", "delivery_id");

  pgm.createTable("email_webhook_events", {
    event_id: { type: "varchar(120)", primaryKey: true },
    delivery_id: {
      type: "uuid",
      notNull: true,
      references: "email_deliveries",
      onDelete: "CASCADE",
    },
    event_type: { type: "varchar(40)", notNull: true },
    provider_occurred_at: { type: "timestamptz", notNull: true },
    received_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint("email_webhook_events", "email_webhook_events_type_check", {
    check: `event_type IN (${quoted(WEBHOOK_EVENTS)})`,
  });
  pgm.createIndex("email_webhook_events", "delivery_id");

  pgm.sql(`
    CREATE FUNCTION validate_email_delivery_password_token() RETURNS trigger AS $$
    DECLARE
      token_purpose varchar(20);
      token_user_id uuid;
    BEGIN
      IF NEW.message_type IN ('admin_account_setup', 'admin_password_reset') THEN
        IF NEW.password_token_id IS NULL OR NEW.admin_user_id IS NULL THEN
          RAISE EXCEPTION 'Admin password email requires its user and password token'
            USING ERRCODE = '23514';
        END IF;
        SELECT purpose, user_id INTO token_purpose, token_user_id
        FROM admin_password_tokens WHERE id = NEW.password_token_id;
        IF token_purpose IS NULL
           OR token_user_id <> NEW.admin_user_id
           OR (NEW.message_type = 'admin_account_setup' AND token_purpose <> 'setup')
           OR (NEW.message_type = 'admin_password_reset' AND token_purpose <> 'reset') THEN
          RAISE EXCEPTION 'Admin password email token does not match its user or purpose'
            USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.password_token_id IS NOT NULL THEN
        RAISE EXCEPTION 'Only Admin password email may reference a password token'
          USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER email_deliveries_password_token_trigger
      BEFORE INSERT OR UPDATE OF message_type, admin_user_id, password_token_id
      ON email_deliveries
      FOR EACH ROW EXECUTE FUNCTION validate_email_delivery_password_token();
  `);
}

export async function down(pgm) {
  pgm.sql(
    "DROP TRIGGER IF EXISTS email_deliveries_password_token_trigger ON email_deliveries"
  );
  pgm.sql("DROP FUNCTION IF EXISTS validate_email_delivery_password_token()");
  pgm.dropTable("email_webhook_events");
  pgm.dropTable("email_delivery_attempts");
  pgm.dropTable("email_deliveries");
}
