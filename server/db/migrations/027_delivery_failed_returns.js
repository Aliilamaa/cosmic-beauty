/* Delivery Failed, and the internal return that follows it.
 *
 * A dispatched Order that could not be delivered is no longer forced through
 * a status that lies about where the goods are. `delivery_failed` records
 * exactly that: the Order is settled, the stock is not back yet. Releasing it
 * is a separate, explicit act (Confirm Returned Stock), which writes an
 * `inventory_status` event rather than an `order_status` one -- the Order's
 * customer-facing status does not change when a box comes back to the shelf.
 *
 * Two widened CHECK constraints, nothing else. No column is added, no row is
 * rewritten, and `denied` is left entirely alone: it stays a legal status, a
 * legal inventory source and a legal refund origin, so every historical
 * denied Order keeps rendering and refunding exactly as it does today.
 * Retiring it is a code change, already made; removing it from the schema is
 * a later migration that needs production data checked first.
 *
 * `failed_delivery_return` and `refund_return` need no schema work at all:
 * both have been legal inventory_history sources since 005, and neither is
 * covered by inventory_history_order_check, which is deliberately left as it
 * is -- widening it would retroactively judge pre-Order history rows that
 * were written under the looser rule.
 */

export async function up(pgm) {
  pgm.dropConstraint("orders", "orders_status_check");
  pgm.addConstraint("orders", "orders_status_check", {
    check:
      "status IN ('placed','confirmed','out_for_delivery','delivered','delivery_failed','denied','refunded','cancelled')",
  });

  pgm.dropConstraint("order_status_history", "order_status_history_type_check");
  pgm.addConstraint("order_status_history", "order_status_history_type_check", {
    check:
      "event_type IN ('order_status','payment_status','inventory_status') AND to_value=btrim(to_value) AND (from_value IS NULL OR from_value=btrim(from_value)) AND (reason IS NULL OR (reason=btrim(reason) AND length(reason)>0))",
  });
}

export async function down(pgm) {
  /* Refuse rather than silently destroy a real business record, the same
     stance as 017, 023 and 024: a delivery_failed Order has no other status
     to fall back to, and a returned-stock event has no other event type. */
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS(SELECT 1 FROM orders WHERE status='delivery_failed')
        OR EXISTS(SELECT 1 FROM order_status_history WHERE event_type='inventory_status')
      THEN
        RAISE EXCEPTION 'Migration 027 rollback would delete failed-delivery Order data'
          USING ERRCODE='23514';
      END IF;
    END;
    $$;
  `);

  pgm.dropConstraint("order_status_history", "order_status_history_type_check");
  pgm.addConstraint("order_status_history", "order_status_history_type_check", {
    check:
      "event_type IN ('order_status','payment_status') AND to_value=btrim(to_value) AND (from_value IS NULL OR from_value=btrim(from_value)) AND (reason IS NULL OR (reason=btrim(reason) AND length(reason)>0))",
  });

  pgm.dropConstraint("orders", "orders_status_check");
  pgm.addConstraint("orders", "orders_status_check", {
    check:
      "status IN ('placed','confirmed','out_for_delivery','delivered','denied','refunded','cancelled')",
  });
}
