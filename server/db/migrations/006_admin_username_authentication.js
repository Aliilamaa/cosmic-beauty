const RESERVED_USERNAMES = [
  "admin",
  "administrator",
  "root",
  "system",
  "staff",
  "support",
  "security",
  "owner",
  "api",
  "www",
  "cosmicbeauty",
  "cosmic.beauty",
  "cosmic_beauty",
  "cosmic-beauty",
];

export async function up(pgm) {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM admin_users) THEN
        RAISE EXCEPTION
          'Migration 006 requires admin_users to be empty; an explicit username mapping procedure must be approved'
          USING ERRCODE = '23514';
      END IF;
    END;
    $$;
  `);

  pgm.addColumn("admin_users", {
    username: { type: "varchar(32)", notNull: true },
  });
  pgm.addConstraint("admin_users", "admin_users_username_normalized_check", {
    check: "username = lower(btrim(username))",
  });
  pgm.addConstraint("admin_users", "admin_users_username_format_check", {
    check:
      "username ~ '^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$' AND username !~ '[._-]{2}'",
  });
  pgm.addConstraint("admin_users", "admin_users_username_reserved_check", {
    check: `username NOT IN (${RESERVED_USERNAMES.map(
      (username) => `'${username}'`
    ).join(", ")})`,
  });
  pgm.addConstraint("admin_users", "admin_users_username_key", {
    unique: "username",
  });

  pgm.dropConstraint("auth_rate_limits", "auth_rate_limits_scope_check");
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_scope_check", {
    check:
      "scope IN ('email', 'email_source', 'username', 'username_source', 'client_ip')",
  });
}

export async function down(pgm) {
  pgm.sql(
    "DELETE FROM auth_rate_limits WHERE scope IN ('username', 'username_source')"
  );
  pgm.dropConstraint("auth_rate_limits", "auth_rate_limits_scope_check");
  pgm.addConstraint("auth_rate_limits", "auth_rate_limits_scope_check", {
    check: "scope IN ('email', 'email_source', 'client_ip')",
  });

  pgm.dropConstraint("admin_users", "admin_users_username_key");
  pgm.dropConstraint("admin_users", "admin_users_username_reserved_check");
  pgm.dropConstraint("admin_users", "admin_users_username_format_check");
  pgm.dropConstraint("admin_users", "admin_users_username_normalized_check");
  pgm.dropColumn("admin_users", "username");
}
