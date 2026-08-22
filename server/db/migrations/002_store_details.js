export async function up(pgm) {
  pgm.createTable("store_details", {
    id: { type: "smallint", primaryKey: true },
    support_email: { type: "varchar(254)", notNull: true },
    business_phone: { type: "varchar(32)", notNull: true },
    instagram_url: { type: "text" },
    order_notification_email: { type: "varchar(254)", notNull: true },
    beirut_delivery_fee_cents: { type: "integer", notNull: true },
    outside_beirut_delivery_fee_cents: { type: "integer", notNull: true },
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
    updated_by: {
      type: "uuid",
      notNull: true,
      references: "admin_users",
      onDelete: "RESTRICT",
    },
  });
  pgm.addConstraint("store_details", "store_details_singleton_check", {
    check: "id = 1",
  });
  pgm.addConstraint("store_details", "store_details_fees_check", {
    check:
      "beirut_delivery_fee_cents >= 0 AND outside_beirut_delivery_fee_cents >= 0",
  });
  pgm.addConstraint("store_details", "store_details_timestamps_check", {
    check: "updated_at >= created_at",
  });
}

export async function down(pgm) {
  pgm.dropTable("store_details");
}
