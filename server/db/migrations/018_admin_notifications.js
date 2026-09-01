const NOTIFICATION_TYPES = ["new_order", "new_login"];

const quoted = (values) => values.map((value) => `'${value}'`).join(", ");

export async function up(pgm) {
  pgm.createTable("admin_notifications", {
    id: { type: "uuid", primaryKey: true },
    // Notifications are owned by exactly one account. Ownership lives in the
    // row rather than being derived at read time, so every query can scope by
    // it directly. RESTRICT matches the project's other actor references, and
    // Admin accounts already cannot be deleted (001 trigger), so a notification
    // can never be orphaned.
    recipient_user_id: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
    type: { type: "varchar(40)", notNull: true },
    // Short, server-generated display strings. Deliberately structured columns
    // rather than a jsonb bag: there is no free-form metadata to leak through
    // and nothing that could carry markup.
    title: { type: "varchar(120)", notNull: true },
    body: { type: "varchar(300)", notNull: true, default: "" },
    // Internal dedup/navigation reference. Never serialized as-is; the API
    // projects an Order id only where the protected Admin route needs it, and
    // never projects a session id.
    source_reference_type: { type: "varchar(50)" },
    source_reference_id: { type: "text" },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    read_at: { type: "timestamptz" },
  });

  pgm.addConstraint("admin_notifications", "admin_notifications_type_check", {
    check: `type IN (${quoted(NOTIFICATION_TYPES)})`,
  });
  pgm.addConstraint(
    "admin_notifications",
    "admin_notifications_read_at_check",
    { check: "read_at IS NULL OR read_at >= created_at" }
  );
  pgm.addConstraint("admin_notifications", "admin_notifications_title_check", {
    check: "title = btrim(title) AND length(title) > 0",
  });
  pgm.addConstraint("admin_notifications", "admin_notifications_source_check", {
    check:
      "(source_reference_type IS NULL) = (source_reference_id IS NULL) AND " +
      "(source_reference_id IS NULL OR length(source_reference_id) > 0)",
  });

  // The deduplication guarantee: one notification per recipient per source
  // event. A replayed checkout or a concurrent identical placement collides
  // here rather than relying on an application-level check.
  pgm.addConstraint(
    "admin_notifications",
    "admin_notifications_source_unique",
    {
      unique: ["recipient_user_id", "type", "source_reference_id"],
    }
  );

  // The only read path: one recipient's notifications, newest first.
  pgm.createIndex("admin_notifications", [
    "recipient_user_id",
    { name: "created_at", sort: "DESC" },
    { name: "id", sort: "DESC" },
  ]);
  // Unread counting for the bell badge.
  pgm.createIndex("admin_notifications", "recipient_user_id", {
    name: "admin_notifications_unread_index",
    where: "read_at IS NULL",
  });
  // Age-based retention sweep.
  pgm.createIndex("admin_notifications", "created_at");
}

export async function down(pgm) {
  // Notifications are disposable user-facing convenience state, not immutable
  // financial or legal history, so this drops directly. The refusal guards used
  // by Transactions (015) and Website Content (017) protect records that cannot
  // be reconstructed; nothing here qualifies.
  pgm.dropTable("admin_notifications");
}
