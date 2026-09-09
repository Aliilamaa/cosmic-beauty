import { AppError } from "../utils/appError.js";
import { displayOrderNumber as formatOrderNumber } from "../utils/orderNumbers.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

export const NOTIFICATION_TYPES = Object.freeze({
  NEW_ORDER: "new_order",
});

// The bell carries operational events only. Login notices were withdrawn as a
// product decision, so 'new_login' is no longer produced and any historical
// row is excluded here rather than hidden in React -- the server stays the
// source of truth, and the list and the unread badge cannot disagree.
// The type is still permitted by migration 018's CHECK as a legacy value.
const ACTIVE_TYPES = Object.freeze([NOTIFICATION_TYPES.NEW_ORDER]);

function invalidQuery(message) {
  return new AppError(400, message, "INVALID_NOTIFICATION_QUERY");
}

function notFound() {
  // The same answer for "not yours" and "does not exist", so the endpoint
  // cannot be used to probe whether another account's notification exists.
  return new AppError(404, "Notification not found", "NOT_FOUND");
}

// Explicit allow-list. recipient_user_id, source_reference_type and raw session
// references never leave the server; an Order id ships only because the
// protected Admin route needs it to navigate.
function notificationView(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    readAt: row.read_at,
    ...(row.type === NOTIFICATION_TYPES.NEW_ORDER && row.source_reference_id
      ? {
          orderId: row.source_reference_id,
          ...(row.order_number
            ? { displayOrderNumber: formatOrderNumber(row.order_number) }
            : {}),
        }
      : {}),
  };
}

export function createAdminNotificationService({
  pool,
  realtimePublisher = null,
}) {
  function publishNotificationUpdate(entityId, recipientUserId) {
    if (!realtimePublisher) return;
    try {
      realtimePublisher.publishAdmin(
        "notification.updated",
        { entityId },
        { recipientUserId }
      );
    } catch (error) {
      console.error(
        "Failed to publish committed Notification event:",
        error.message
      );
    }
  }

  /**
   * Fan-out for a committed Order. One set-based statement over active
   * accounts -- never a round trip per recipient -- inside the caller's
   * transaction, so a rolled-back placement leaves no notifications. The
   * unique constraint makes a replayed or concurrent placement a no-op.
   */
  async function notifyNewOrder(
    queryable,
    { orderId, trackingId, displayOrderNumber, totalCents }
  ) {
    const visibleReference = displayOrderNumber ?? trackingId;
    const body = `Order #${visibleReference} placed for USD ${(
      Number(totalCents) / 100
    ).toFixed(2)}`;
    await queryable.query(
      `INSERT INTO admin_notifications
         (id, recipient_user_id, type, title, body,
          source_reference_type, source_reference_id)
       SELECT gen_random_uuid(), users.id, $1, 'New order received', $2,
              'order', $3
         FROM admin_users users
        WHERE users.is_active
       ON CONFLICT (recipient_user_id, type, source_reference_id) DO NOTHING`,
      [NOTIFICATION_TYPES.NEW_ORDER, body, orderId]
    );
  }

  async function listNotifications(recipientUserId, query = {}) {
    const allowed = new Set(["limit"]);
    if (Object.keys(query).some((key) => !allowed.has(key)))
      throw invalidQuery("Unsupported notification query.");
    if (query.limit !== undefined && typeof query.limit !== "string")
      throw invalidQuery("limit must be a single value.");
    let limit = DEFAULT_LIMIT;
    if (query.limit !== undefined) {
      if (!/^[1-9]\d*$/.test(query.limit))
        throw invalidQuery("Notification limit is invalid.");
      limit = Number(query.limit);
      if (limit > MAX_LIMIT)
        throw invalidQuery("Notification limit is invalid.");
    }

    // Ownership and the active-type filter are both predicates, never
    // post-fetch checks. unreadCount is not bounded by the page limit, and it
    // applies the same type filter as the list, so the badge can never
    // disagree with what the panel shows.
    const [rows, unread] = await Promise.all([
      pool.query(
        `SELECT notification.id,notification.type,notification.title,
                notification.body,notification.source_reference_id,
                notification.created_at,notification.read_at,
                order_row.order_number
           FROM admin_notifications notification
           LEFT JOIN orders order_row
             ON order_row.id::text=notification.source_reference_id
            AND notification.source_reference_type='order'
          WHERE notification.recipient_user_id = $1
            AND notification.type = ANY($3)
            AND notification.dismissed_at IS NULL
          ORDER BY notification.created_at DESC, notification.id DESC
          LIMIT $2`,
        [recipientUserId, limit, ACTIVE_TYPES]
      ),
      pool.query(
        `SELECT count(*)::integer count FROM admin_notifications
          WHERE recipient_user_id = $1 AND read_at IS NULL AND type = ANY($2)
            AND dismissed_at IS NULL`,
        [recipientUserId, ACTIVE_TYPES]
      ),
    ]);
    return {
      notifications: rows.rows.map(notificationView),
      unreadCount: unread.rows[0].count,
    };
  }

  async function markRead(recipientUserId, notificationId) {
    if (!UUID_PATTERN.test(String(notificationId ?? ""))) throw notFound();
    const result = await pool.query(
      `WITH changed AS (
         UPDATE admin_notifications
          SET read_at = COALESCE(read_at, now())
        WHERE id = $1 AND recipient_user_id = $2 AND type = ANY($3)
        RETURNING id,type,title,body,source_reference_type,
                  source_reference_id,created_at,read_at
       )
       SELECT changed.*,order_row.order_number FROM changed
       LEFT JOIN orders order_row
         ON order_row.id::text=changed.source_reference_id
        AND changed.source_reference_type='order'`,
      [notificationId, recipientUserId, ACTIVE_TYPES]
    );
    // A foreign id matches zero rows and is indistinguishable from unknown.
    if (!result.rowCount) throw notFound();
    publishNotificationUpdate(notificationId, recipientUserId);
    return { notification: notificationView(result.rows[0]) };
  }

  async function markAllRead(recipientUserId) {
    const result = await pool.query(
      `UPDATE admin_notifications SET read_at = now()
        WHERE recipient_user_id = $1 AND read_at IS NULL AND type = ANY($2)`,
      [recipientUserId, ACTIVE_TYPES]
    );
    if (result.rowCount)
      publishNotificationUpdate(recipientUserId, recipientUserId);
    // Scoped to active types so the reported count matches what the Admin
    // could actually see; an invisible legacy row is never silently touched.
    return { updated: result.rowCount };
  }

  // The read/unread toggle's other direction. Unlike markRead (which is
  // idempotent via COALESCE, matching "opening it marks it read" firing more
  // than once), this always sets read_at -- an explicit "Mark as unread"
  // click means exactly that, every time.
  async function markUnread(recipientUserId, notificationId) {
    if (!UUID_PATTERN.test(String(notificationId ?? ""))) throw notFound();
    const result = await pool.query(
      `WITH changed AS (
         UPDATE admin_notifications
          SET read_at = NULL
        WHERE id = $1 AND recipient_user_id = $2 AND type = ANY($3)
        RETURNING id,type,title,body,source_reference_type,
                  source_reference_id,created_at,read_at
       )
       SELECT changed.*,order_row.order_number FROM changed
       LEFT JOIN orders order_row
         ON order_row.id::text=changed.source_reference_id
        AND changed.source_reference_type='order'`,
      [notificationId, recipientUserId, ACTIVE_TYPES]
    );
    if (!result.rowCount) throw notFound();
    publishNotificationUpdate(notificationId, recipientUserId);
    return { notification: notificationView(result.rows[0]) };
  }

  // Dismissed notifications are disposable UI state, not deleted rows:
  // simplest to reason about, and it costs nothing since nothing else reads
  // this table's history.
  async function dismiss(recipientUserId, notificationId) {
    if (!UUID_PATTERN.test(String(notificationId ?? ""))) throw notFound();
    const result = await pool.query(
      `UPDATE admin_notifications
          SET dismissed_at = COALESCE(dismissed_at, now())
        WHERE id = $1 AND recipient_user_id = $2 AND type = ANY($3)
        RETURNING id`,
      [notificationId, recipientUserId, ACTIVE_TYPES]
    );
    if (!result.rowCount) throw notFound();
    publishNotificationUpdate(notificationId, recipientUserId);
    return { dismissed: true };
  }

  return {
    notifyNewOrder,
    listNotifications,
    markRead,
    markAllRead,
    markUnread,
    dismiss,
  };
}
