/* Order cancellation.
 *
 * Deny is retired for new orders. The replacement is a real `cancelled`
 * status, reachable only from `confirmed` -- an order that has not yet been
 * dispatched, and (per updatePayment's own guard) is always unpaid, so there
 * is never money to reverse.
 *
 * `denied` is NOT removed. It stays a legal status, `denied_at` stays a
 * real column, and `order_denial_return` stays a legal inventory source --
 * every historical denied order keeps rendering and keeps its existing
 * refund path exactly as it does today. Nothing here rewrites a row. This
 * migration only WIDENS three CHECK constraints to also permit the new
 * value, and adds one new nullable timestamp.
 */

export async function up(pgm) {
  pgm.dropConstraint("orders", "orders_status_check");
  pgm.addConstraint("orders", "orders_status_check", {
    check:
      "status IN ('placed','confirmed','out_for_delivery','delivered','denied','refunded','cancelled')",
  });

  pgm.addColumns("orders", {
    cancelled_at: { type: "timestamptz" },
  });

  pgm.dropConstraint("orders", "orders_state_timestamps_check");
  pgm.addConstraint("orders", "orders_state_timestamps_check", {
    check:
      "version>=1 AND updated_at>=placed_at AND (paid_at IS NULL OR paid_at>=placed_at) AND (denied_at IS NULL OR denied_at>=placed_at) AND (delivered_at IS NULL OR delivered_at>=placed_at) AND (inventory_restocked_at IS NULL OR inventory_restocked_at>=placed_at) AND (cancelled_at IS NULL OR cancelled_at>=placed_at)",
  });

  /* The inventory-history source list gains one entry, sitting beside
     order_denial_return with the identical shape: a positive restock
     against a named order, with an actor recorded. Cancellation reuses the
     Deny reversal mechanics exactly, under a new semantic name so a report
     can tell "returned because denied" apart from "returned because
     cancelled" without inspecting the owning order's status. */
  pgm.dropConstraint("inventory_history", "inventory_history_source_check");
  pgm.addConstraint("inventory_history", "inventory_history_source_check", {
    check:
      "source IN ('manual_adjustment','reservation','reservation_release','dispatch','failed_delivery_return','refund_return','catalog_deletion','catalog_mode_transfer','order_placement','order_denial_return','order_cancellation_return')",
  });

  pgm.dropConstraint("inventory_history", "inventory_history_order_check");
  pgm.addConstraint("inventory_history", "inventory_history_order_check", {
    check:
      "source NOT IN ('order_placement','order_denial_return','order_cancellation_return') OR (source_reference_type='order' AND source_reference_id IS NOT NULL AND reserved_change=0 AND ((source='order_placement' AND on_hand_change<0) OR (source IN ('order_denial_return','order_cancellation_return') AND on_hand_change>0 AND actor_user_id IS NOT NULL)))",
  });
}

export async function down(pgm) {
  /* Refuse rather than silently destroy a real business record: a
     cancelled order has no other status to fall back to, and its
     inventory_history rows would fail the narrowed source check on the
     way back down. Same stance as 017 and 023. */
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS(SELECT 1 FROM orders WHERE status='cancelled')
        OR EXISTS(SELECT 1 FROM inventory_history WHERE source='order_cancellation_return')
      THEN
        RAISE EXCEPTION 'Migration 024 rollback would delete cancelled Order data'
          USING ERRCODE='23514';
      END IF;
    END;
    $$;
  `);

  pgm.dropConstraint("inventory_history", "inventory_history_order_check");
  pgm.addConstraint("inventory_history", "inventory_history_order_check", {
    check:
      "source NOT IN ('order_placement','order_denial_return') OR (source_reference_type='order' AND source_reference_id IS NOT NULL AND reserved_change=0 AND ((source='order_placement' AND on_hand_change<0) OR (source='order_denial_return' AND on_hand_change>0 AND actor_user_id IS NOT NULL)))",
  });

  pgm.dropConstraint("inventory_history", "inventory_history_source_check");
  pgm.addConstraint("inventory_history", "inventory_history_source_check", {
    check:
      "source IN ('manual_adjustment','reservation','reservation_release','dispatch','failed_delivery_return','refund_return','catalog_deletion','catalog_mode_transfer','order_placement','order_denial_return')",
  });

  pgm.dropConstraint("orders", "orders_state_timestamps_check");
  pgm.addConstraint("orders", "orders_state_timestamps_check", {
    check:
      "version>=1 AND updated_at>=placed_at AND (paid_at IS NULL OR paid_at>=placed_at) AND (denied_at IS NULL OR denied_at>=placed_at) AND (delivered_at IS NULL OR delivered_at>=placed_at) AND (inventory_restocked_at IS NULL OR inventory_restocked_at>=placed_at)",
  });

  pgm.dropColumns("orders", ["cancelled_at"]);

  pgm.dropConstraint("orders", "orders_status_check");
  pgm.addConstraint("orders", "orders_status_check", {
    check:
      "status IN ('placed','confirmed','out_for_delivery','delivered','denied','refunded')",
  });
}
