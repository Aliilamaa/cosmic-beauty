import { Resend } from "resend";
import {
  assertEmailProviderAdapter,
  EmailProviderError,
} from "./emailProviderAdapter.js";

const RESEND_EMAIL_ENDPOINT = "https://api.resend.com/emails";
const RETRYABLE_CODES = new Set([
  "application_error",
  "concurrent_idempotent_requests",
  "internal_server_error",
  "rate_limit_exceeded",
]);

function assertHeaderValue(value, fieldName) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    Array.from(value).some((character) => {
      const code = character.codePointAt(0);
      return code <= 31 || code === 127;
    })
  ) {
    throw new TypeError(`${fieldName} is invalid`);
  }
  return value;
}

function providerError(status, providerCode, timedOut = false) {
  const code =
    typeof providerCode === "string" && providerCode.length <= 80
      ? providerCode
      : null;
  const retryable =
    timedOut ||
    status === 429 ||
    status >= 500 ||
    (code !== null && RETRYABLE_CODES.has(code));
  return new EmailProviderError({
    category: timedOut
      ? "timeout"
      : status === 429
        ? "rate_limited"
        : status >= 500
          ? "provider_unavailable"
          : "provider_rejected",
    code,
    retryable,
  });
}

export function createResendEmailProvider({
  apiKey,
  fromName,
  fromAddress,
  replyToAddress,
  webhookSigningSecret,
  timeoutMilliseconds = 10_000,
  fetchImpl = fetch,
  resendClient = null,
}) {
  assertHeaderValue(apiKey, "Resend API key");
  assertHeaderValue(fromName, "Email From name");
  assertHeaderValue(fromAddress, "Email From address");
  assertHeaderValue(replyToAddress, "Email Reply-To address");
  assertHeaderValue(webhookSigningSecret, "Resend webhook signing secret");
  const verifier = resendClient || new Resend(apiKey);

  const adapter = {
    async send({ to, subject, html, text, idempotencyKey }) {
      assertHeaderValue(to, "Email recipient");
      assertHeaderValue(subject, "Email subject");
      assertHeaderValue(idempotencyKey, "Email idempotency key");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMilliseconds);
      timeout.unref?.();
      let response;
      try {
        response = await fetchImpl(RESEND_EMAIL_ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
            "User-Agent": "cosmic-beauty/transactional-email",
          },
          body: JSON.stringify({
            from: `${fromName} <${fromAddress}>`,
            to: [to],
            reply_to: replyToAddress,
            subject,
            html,
            text,
          }),
          signal: controller.signal,
        });
      } catch {
        throw providerError(0, null, controller.signal.aborted);
      } finally {
        clearTimeout(timeout);
      }

      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw providerError(response.status, body.name);
      }
      if (typeof body.id !== "string" || body.id.length === 0) {
        throw providerError(502, "invalid_provider_response");
      }
      return { providerMessageId: body.id };
    },

    verifyWebhook({ payload, eventId, timestamp, signature }) {
      for (const [value, name] of [
        [payload, "Webhook payload"],
        [eventId, "Webhook event ID"],
        [timestamp, "Webhook timestamp"],
        [signature, "Webhook signature"],
      ]) {
        assertHeaderValue(value, name);
      }
      return verifier.webhooks.verify({
        payload,
        headers: { id: eventId, timestamp, signature },
        webhookSecret: webhookSigningSecret,
      });
    },
  };

  return assertEmailProviderAdapter(adapter);
}
