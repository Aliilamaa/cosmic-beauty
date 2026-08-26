import { createId } from "../utils/authTokens.js";
import { validateEmail } from "../utils/validation.js";
import {
  getEmailTemplateKey,
  renderEmailTemplate,
} from "../utils/emailTemplates.js";
import { EmailProviderError } from "./emailProviderAdapter.js";

const RETRY_DELAYS_MILLISECONDS = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  6 * 60 * 60_000,
];
const LEASE_MILLISECONDS = 2 * 60_000;
const WEBHOOK_STATES = Object.freeze({
  "email.sent": { state: "accepted", rank: 1 },
  "email.delivery_delayed": { state: "accepted", rank: 2 },
  "email.failed": { state: "failed", rank: 4 },
  "email.delivered": { state: "delivered", rank: 5 },
  "email.bounced": { state: "bounced", rank: 5 },
  "email.complained": { state: "complained", rank: 5 },
  "email.suppressed": { state: "suppressed", rank: 5 },
});

function safeCode(value) {
  return typeof value === "string" && /^[a-z0-9_-]{1,80}$/i.test(value)
    ? value
    : null;
}

function mapDeliveryRow(row) {
  return {
    id: row.id,
    messageType: row.message_type,
    templateKey: row.template_key,
    ciphertext: row.payload_ciphertext,
    iv: row.payload_iv,
    authTag: row.payload_auth_tag,
    payloadVersion: row.payload_version,
    idempotencyKey: row.idempotency_key,
    attemptCount: row.attempt_count,
    leaseToken: row.lease_token,
  };
}

export function createEmailDeliveryService({
  pool,
  emailProvider,
  payloadCrypto,
  now = () => new Date(),
}) {
  async function withTransaction(callback) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function enqueue(
    queryable,
    {
      messageType,
      recipientEmail,
      templateData,
      deduplicationKey,
      adminUserId = null,
      passwordTokenId = null,
      sourceReferenceType = null,
      sourceReferenceId = null,
    }
  ) {
    const email = validateEmail(recipientEmail, "Email recipient");
    const templateKey = getEmailTemplateKey(messageType);
    renderEmailTemplate(messageType, templateData, templateKey);
    if (typeof deduplicationKey !== "string" || deduplicationKey.length === 0) {
      throw new TypeError("Email delivery deduplication key is required");
    }
    const deliveryId = createId();
    const encrypted = payloadCrypto.encrypt(
      { recipientEmail: email, templateData },
      { deliveryId, templateKey }
    );
    const result = await queryable.query(
      `INSERT INTO email_deliveries
        (id, message_type, template_key, recipient_fingerprint,
         payload_ciphertext, payload_iv, payload_auth_tag, payload_version,
         admin_user_id, password_token_id, source_reference_type,
         source_reference_id, deduplication_key, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT DO NOTHING
       RETURNING id, state`,
      [
        deliveryId,
        messageType,
        templateKey,
        payloadCrypto.fingerprint(email),
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.authTag,
        encrypted.payloadVersion,
        adminUserId,
        passwordTokenId,
        sourceReferenceType,
        sourceReferenceId,
        payloadCrypto.deduplicationKey(deduplicationKey),
        `email/${deliveryId}`,
      ]
    );
    if (result.rowCount === 1) {
      return { deliveryId, state: result.rows[0].state, created: true };
    }
    const existing = await queryable.query(
      `SELECT id, state FROM email_deliveries
       WHERE deduplication_key = $1`,
      [payloadCrypto.deduplicationKey(deduplicationKey)]
    );
    if (existing.rowCount !== 1) {
      throw new Error("Email delivery deduplication lookup failed");
    }
    return {
      deliveryId: existing.rows[0].id,
      state: existing.rows[0].state,
      created: false,
    };
  }

  async function claimNext() {
    return withTransaction(async (client) => {
      const result = await client.query(
        `SELECT id, message_type, template_key, payload_ciphertext, payload_iv,
                payload_auth_tag, payload_version, idempotency_key, attempt_count
         FROM email_deliveries
         WHERE (
           state IN ('pending', 'retry_wait') AND next_attempt_at <= now()
         ) OR (
           state = 'processing' AND lease_expires_at <= now()
         )
         ORDER BY next_attempt_at, created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1`
      );
      if (result.rowCount === 0) return null;
      const delivery = mapDeliveryRow(result.rows[0]);
      delivery.leaseToken = createId();
      const update = await client.query(
        `UPDATE email_deliveries
         SET state='processing', lease_expires_at=$2, lease_token=$3,
             updated_at=now()
         WHERE id=$1`,
        [
          delivery.id,
          new Date(now().getTime() + LEASE_MILLISECONDS),
          delivery.leaseToken,
        ]
      );
      if (update.rowCount !== 1) {
        throw new Error("Email delivery could not be leased");
      }
      return delivery;
    });
  }

  async function recordAccepted(delivery, attemptNumber, startedAt, result) {
    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO email_delivery_attempts
          (id, delivery_id, attempt_number, outcome, started_at, finished_at)
         VALUES ($1,$2,$3,'accepted',$4,$5)`,
        [createId(), delivery.id, attemptNumber, startedAt, now()]
      );
      const update = await client.query(
        `UPDATE email_deliveries
         SET state='accepted', attempt_count=$2, lease_expires_at=NULL,
             lease_token=NULL,
             provider_message_id=$3, provider_state_rank=1,
             accepted_at=now(), updated_at=now(),
             payload_ciphertext=NULL, payload_iv=NULL, payload_auth_tag=NULL,
             last_error_category=NULL, last_error_code=NULL
         WHERE id=$1 AND lease_token=$4`,
        [
          delivery.id,
          attemptNumber,
          result.providerMessageId,
          delivery.leaseToken,
        ]
      );
      if (update.rowCount !== 1) {
        throw new Error("Email delivery lease was lost before acceptance");
      }
    });
  }

  async function recordFailure(delivery, attemptNumber, startedAt, error) {
    const providerFailure = error instanceof EmailProviderError;
    const category = providerFailure ? error.category : "internal";
    const code = providerFailure ? safeCode(error.code) : null;
    const retryable = providerFailure && error.retryable;
    const retryDelay = RETRY_DELAYS_MILLISECONDS[attemptNumber - 1];
    const willRetry = retryable && retryDelay !== undefined;
    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO email_delivery_attempts
          (id, delivery_id, attempt_number, outcome, error_category,
           error_code, started_at, finished_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          createId(),
          delivery.id,
          attemptNumber,
          willRetry ? "transient_failure" : "permanent_failure",
          category,
          code,
          startedAt,
          now(),
        ]
      );
      if (willRetry) {
        const update = await client.query(
          `UPDATE email_deliveries
           SET state='retry_wait', attempt_count=$2, lease_expires_at=NULL,
               lease_token=NULL,
               next_attempt_at=$3, updated_at=now(),
               last_error_category=$4, last_error_code=$5
           WHERE id=$1 AND lease_token=$6`,
          [
            delivery.id,
            attemptNumber,
            new Date(now().getTime() + retryDelay),
            category,
            code,
            delivery.leaseToken,
          ]
        );
        if (update.rowCount !== 1) {
          throw new Error("Email delivery lease was lost before retry");
        }
      } else {
        const update = await client.query(
          `UPDATE email_deliveries
           SET state='failed', attempt_count=$2, lease_expires_at=NULL,
               lease_token=NULL,
               terminal_at=now(), updated_at=now(),
               payload_ciphertext=NULL, payload_iv=NULL, payload_auth_tag=NULL,
               last_error_category=$3, last_error_code=$4
           WHERE id=$1 AND lease_token=$5`,
          [delivery.id, attemptNumber, category, code, delivery.leaseToken]
        );
        if (update.rowCount !== 1) {
          throw new Error("Email delivery lease was lost before failure");
        }
      }
    });
    return { willRetry, category };
  }

  async function processNext() {
    const delivery = await claimNext();
    if (!delivery) return null;
    const startedAt = now();
    const attemptNumber = delivery.attemptCount + 1;
    let result;
    try {
      const payload = payloadCrypto.decrypt(delivery, {
        deliveryId: delivery.id,
        templateKey: delivery.templateKey,
      });
      const rendered = renderEmailTemplate(
        delivery.messageType,
        payload.templateData,
        delivery.templateKey
      );
      result = await emailProvider.send({
        to: payload.recipientEmail,
        ...rendered,
        idempotencyKey: delivery.idempotencyKey,
      });
    } catch (error) {
      const result = await recordFailure(
        delivery,
        attemptNumber,
        startedAt,
        error
      );
      return {
        deliveryId: delivery.id,
        state: result.willRetry ? "retry_wait" : "failed",
      };
    }
    await recordAccepted(delivery, attemptNumber, startedAt, result);
    return { deliveryId: delivery.id, state: "accepted" };
  }

  async function runBatch(batchSize = 10) {
    const results = [];
    while (results.length < batchSize) {
      const result = await processNext();
      if (!result) break;
      results.push(result);
    }
    return results;
  }

  async function recordWebhook({ eventId, event }) {
    const state = WEBHOOK_STATES[event?.type];
    const providerMessageId = event?.data?.email_id;
    const occurredAt = new Date(event?.created_at);
    if (
      !state ||
      typeof eventId !== "string" ||
      eventId.length === 0 ||
      typeof providerMessageId !== "string" ||
      providerMessageId.length === 0 ||
      Number.isNaN(occurredAt.getTime())
    ) {
      return { accepted: false, reason: "unsupported" };
    }

    return withTransaction(async (client) => {
      const delivery = await client.query(
        `SELECT id FROM email_deliveries
         WHERE provider_message_id=$1 FOR UPDATE`,
        [providerMessageId]
      );
      if (delivery.rowCount !== 1) {
        return { accepted: false, reason: "unmatched" };
      }
      const inserted = await client.query(
        `INSERT INTO email_webhook_events
          (event_id, delivery_id, event_type, provider_occurred_at)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [eventId, delivery.rows[0].id, event.type, occurredAt]
      );
      if (inserted.rowCount === 0) {
        return { accepted: true, duplicate: true };
      }
      await client.query(
        `UPDATE email_deliveries
         SET state = CASE
               WHEN $3 > provider_state_rank
                 OR ($3 = provider_state_rank AND (provider_event_at IS NULL OR $4 >= provider_event_at))
               THEN $2 ELSE state END,
             provider_state_rank = GREATEST(provider_state_rank, $3),
             provider_event_at = CASE
               WHEN $3 > provider_state_rank
                 OR ($3 = provider_state_rank AND (provider_event_at IS NULL OR $4 >= provider_event_at))
               THEN $4 ELSE provider_event_at END,
             delivered_at = CASE WHEN $2='delivered' THEN COALESCE(delivered_at,$4) ELSE delivered_at END,
             terminal_at = CASE WHEN $2 IN ('failed','bounced','complained','suppressed')
               THEN COALESCE(terminal_at,$4) ELSE terminal_at END,
             updated_at=now()
         WHERE id=$1`,
        [delivery.rows[0].id, state.state, state.rank, occurredAt]
      );
      return { accepted: true, duplicate: false };
    });
  }

  async function cleanupTerminal() {
    const result = await pool.query(
      `WITH doomed AS (
         SELECT id FROM email_deliveries
         WHERE COALESCE(terminal_at, delivered_at, accepted_at)
           < now() - interval '90 days'
         ORDER BY COALESCE(terminal_at, delivered_at, accepted_at)
         LIMIT 500
       )
       DELETE FROM email_deliveries WHERE id IN (SELECT id FROM doomed)`
    );
    return result.rowCount;
  }

  return {
    cleanupTerminal,
    enqueue,
    processNext,
    recordWebhook,
    runBatch,
  };
}

export { RETRY_DELAYS_MILLISECONDS };
