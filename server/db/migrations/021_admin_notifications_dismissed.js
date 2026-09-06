export async function up(pgm) {
  // A dismissed notification is disposable UI state, the same category
  // read_at already belongs to (018's down-migration rationale) -- so this
  // adds one nullable timestamp rather than a soft-delete flag plus its own
  // audit trail.
  pgm.addColumn("admin_notifications", {
    dismissed_at: { type: "timestamptz" },
  });
  pgm.addConstraint(
    "admin_notifications",
    "admin_notifications_dismissed_at_check",
    { check: "dismissed_at IS NULL OR dismissed_at >= created_at" }
  );
}

export async function down(pgm) {
  pgm.dropColumn("admin_notifications", "dismissed_at");
}
