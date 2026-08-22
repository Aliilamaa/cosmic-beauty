export async function up(pgm) {
  pgm.createTable("admin_users", {
    id: { type: "uuid", primaryKey: true },
    name: { type: "varchar(120)", notNull: true },
    email: { type: "varchar(254)", notNull: true, unique: true },
    role: { type: "varchar(20)", notNull: true },
    password_hash: { type: "text" },
    password_set_at: { type: "timestamptz" },
    is_active: { type: "boolean", notNull: true, default: true },
    created_by: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    deactivated_at: { type: "timestamptz" },
    deactivated_by: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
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
  });

  pgm.addConstraint("admin_users", "admin_users_role_check", {
    check: "role IN ('admin', 'staff')",
  });
  pgm.addConstraint("admin_users", "admin_users_email_normalized_check", {
    check: "email = lower(btrim(email))",
  });
  pgm.addConstraint("admin_users", "admin_users_password_state_check", {
    check: "(password_hash IS NULL) = (password_set_at IS NULL)",
  });
  pgm.addConstraint("admin_users", "admin_users_deactivation_state_check", {
    check:
      "(is_active AND deactivated_at IS NULL AND deactivated_by IS NULL) OR " +
      "(NOT is_active AND deactivated_at IS NOT NULL)",
  });
  pgm.addConstraint("admin_users", "admin_users_timestamps_check", {
    check:
      "updated_at >= created_at AND " +
      "(deactivated_at IS NULL OR deactivated_at >= created_at)",
  });
  pgm.createIndex("admin_users", ["role", "is_active"]);

  pgm.createTable("admin_sessions", {
    id: { type: "uuid", primaryKey: true },
    user_id: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    token_hash: { type: "char(64)", notNull: true, unique: true },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    expires_at: { type: "timestamptz", notNull: true },
    last_seen_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    revoked_at: { type: "timestamptz" },
    revoked_reason: { type: "varchar(50)" },
  });
  pgm.addConstraint("admin_sessions", "admin_sessions_timestamps_check", {
    check:
      "expires_at > created_at AND last_seen_at >= created_at AND " +
      "((revoked_at IS NULL AND revoked_reason IS NULL) OR " +
      "(revoked_at IS NOT NULL AND revoked_reason IS NOT NULL AND revoked_at >= created_at))",
  });
  pgm.createIndex("admin_sessions", "user_id");
  pgm.createIndex("admin_sessions", "expires_at");

  pgm.createTable("admin_session_csrf_tokens", {
    id: { type: "uuid", primaryKey: true },
    session_id: {
      type: "uuid",
      notNull: true,
      references: "admin_sessions",
      onDelete: "CASCADE",
    },
    token_hash: { type: "char(64)", notNull: true, unique: true },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    expires_at: { type: "timestamptz", notNull: true },
  });
  pgm.addConstraint(
    "admin_session_csrf_tokens",
    "admin_session_csrf_tokens_expiration_check",
    { check: "expires_at > created_at" }
  );
  pgm.createIndex("admin_session_csrf_tokens", "session_id");
  pgm.createIndex("admin_session_csrf_tokens", "expires_at");

  pgm.createTable("admin_password_tokens", {
    id: { type: "uuid", primaryKey: true },
    user_id: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    purpose: { type: "varchar(20)", notNull: true },
    token_hash: { type: "char(64)", notNull: true, unique: true },
    created_by: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    expires_at: { type: "timestamptz", notNull: true },
    consumed_at: { type: "timestamptz" },
    invalidated_at: { type: "timestamptz" },
  });
  pgm.addConstraint(
    "admin_password_tokens",
    "admin_password_tokens_purpose_check",
    {
      check: "purpose IN ('setup', 'reset')",
    }
  );
  pgm.addConstraint(
    "admin_password_tokens",
    "admin_password_tokens_timestamps_check",
    {
      check:
        "expires_at > created_at AND NOT (consumed_at IS NOT NULL AND invalidated_at IS NOT NULL) AND " +
        "(consumed_at IS NULL OR (consumed_at >= created_at AND consumed_at < expires_at)) AND " +
        "(invalidated_at IS NULL OR invalidated_at >= created_at)",
    }
  );
  pgm.createIndex("admin_password_tokens", ["user_id", "purpose"]);
  pgm.createIndex("admin_password_tokens", "expires_at");

  pgm.createTable("auth_rate_limits", {
    key_hash: { type: "char(64)", primaryKey: true },
    scope: { type: "varchar(30)", notNull: true },
    window_started_at: { type: "timestamptz", notNull: true },
    expires_at: { type: "timestamptz", notNull: true },
    attempt_count: { type: "integer", notNull: true },
    blocked_until: { type: "timestamptz" },
    updated_at: { type: "timestamptz", notNull: true },
  });
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_scope_check", {
    check: "scope IN ('email', 'email_source', 'client_ip')",
  });
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_state_check", {
    check:
      "attempt_count >= 1 AND expires_at > window_started_at AND " +
      "updated_at >= window_started_at AND " +
      "(blocked_until IS NULL OR blocked_until >= window_started_at) AND " +
      "expires_at >= COALESCE(blocked_until, window_started_at)",
  });
  pgm.createIndex("auth_rate_limits", "expires_at");

  pgm.createTable("audit_events", {
    id: { type: "uuid", primaryKey: true },
    actor_user_id: {
      type: "uuid",
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    action: { type: "varchar(80)", notNull: true },
    target_type: { type: "varchar(50)", notNull: true },
    target_id: { type: "text" },
    metadata: {
      type: "jsonb",
      notNull: true,
      default: pgm.func("'{}'::jsonb"),
    },
    occurred_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.createIndex("audit_events", "occurred_at");
  pgm.createIndex("audit_events", "actor_user_id");
  pgm.createIndex("audit_events", ["target_type", "target_id"]);

  pgm.sql(`
    CREATE FUNCTION protect_admin_users() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Admin accounts cannot be deleted' USING ERRCODE = '23514';
      END IF;

      IF OLD.role = 'admin' AND OLD.is_active
         AND (NEW.role <> 'admin' OR NOT NEW.is_active) THEN
        PERFORM pg_advisory_xact_lock(2026082201);
        IF NOT EXISTS (
          SELECT 1 FROM admin_users
          WHERE id <> OLD.id AND role = 'admin' AND is_active
        ) THEN
          RAISE EXCEPTION 'The final active Admin must be retained' USING ERRCODE = '23514';
        END IF;
      END IF;

      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER admin_users_retention_trigger
      BEFORE UPDATE OF role, is_active OR DELETE ON admin_users
      FOR EACH ROW EXECUTE FUNCTION protect_admin_users();

    CREATE FUNCTION prevent_audit_event_changes() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Audit events are immutable' USING ERRCODE = '23514';
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER audit_events_immutable_trigger
      BEFORE UPDATE OR DELETE ON audit_events
      FOR EACH ROW EXECUTE FUNCTION prevent_audit_event_changes();
  `);
}

export async function down(pgm) {
  pgm.sql(
    "DROP TRIGGER IF EXISTS audit_events_immutable_trigger ON audit_events"
  );
  pgm.sql("DROP FUNCTION IF EXISTS prevent_audit_event_changes()");
  pgm.sql(
    "DROP TRIGGER IF EXISTS admin_users_retention_trigger ON admin_users"
  );
  pgm.sql("DROP FUNCTION IF EXISTS protect_admin_users()");
  pgm.dropTable("audit_events");
  pgm.dropTable("auth_rate_limits");
  pgm.dropTable("admin_password_tokens");
  pgm.dropTable("admin_session_csrf_tokens");
  pgm.dropTable("admin_sessions");
  pgm.dropTable("admin_users");
}
