import { recordAudit } from "./auditService.js";
import { validateStoreDetails } from "../utils/validation.js";

function publicDetails(row) {
  if (!row) return null;
  return {
    supportEmail: row.support_email,
    businessPhone: row.business_phone,
    instagramUrl: row.instagram_url,
    orderNotificationEmail: row.order_notification_email,
    beirutDeliveryFeeCents: row.beirut_delivery_fee_cents,
    outsideBeirutDeliveryFeeCents: row.outside_beirut_delivery_fee_cents,
    updatedAt: row.updated_at,
  };
}

export function createStoreDetailsService({ pool }) {
  async function getDetails() {
    const result = await pool.query("SELECT * FROM store_details WHERE id = 1");
    return {
      configured: result.rowCount === 1,
      details: publicDetails(result.rows[0]),
    };
  }

  async function saveDetails(input, actorUserId) {
    const details = validateStoreDetails(input);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `INSERT INTO store_details
          (id, support_email, business_phone, instagram_url,
           order_notification_email, beirut_delivery_fee_cents,
           outside_beirut_delivery_fee_cents, updated_by)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET
           support_email = EXCLUDED.support_email,
           business_phone = EXCLUDED.business_phone,
           instagram_url = EXCLUDED.instagram_url,
           order_notification_email = EXCLUDED.order_notification_email,
           beirut_delivery_fee_cents = EXCLUDED.beirut_delivery_fee_cents,
           outside_beirut_delivery_fee_cents = EXCLUDED.outside_beirut_delivery_fee_cents,
           updated_at = now(), updated_by = EXCLUDED.updated_by
         RETURNING *`,
        [
          details.supportEmail,
          details.businessPhone,
          details.instagramUrl,
          details.orderNotificationEmail,
          details.beirutDeliveryFeeCents,
          details.outsideBeirutDeliveryFeeCents,
          actorUserId,
        ]
      );
      await recordAudit(client, {
        actorUserId,
        action: "store_details.updated",
        targetType: "store_details",
        targetId: "1",
        metadata: {
          changedFields: [
            "supportEmail",
            "businessPhone",
            "instagramUrl",
            "orderNotificationEmail",
            "beirutDeliveryFeeCents",
            "outsideBeirutDeliveryFeeCents",
          ],
        },
      });
      await client.query("COMMIT");
      return publicDetails(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  return { getDetails, saveDetails };
}
