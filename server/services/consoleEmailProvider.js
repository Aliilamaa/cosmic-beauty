import { createHash } from "node:crypto";
import {
  assertEmailProviderAdapter,
  EmailProviderError,
} from "./emailProviderAdapter.js";

const BORDER = "=".repeat(40);

function assertPrintableValue(value, fieldName) {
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

/**
 * Development-only provider that prints the already-rendered, customer-safe
 * email body to the backend terminal instead of delivering it.
 *
 * It sits behind the same adapter contract as the Resend provider, so the
 * encrypted outbox, worker, retry/dedup lifecycle and delivery-state handling
 * are all reused unchanged. Only the final transport differs.
 */
export function createConsoleEmailProvider({ logger = console } = {}) {
  const adapter = {
    async send({ to, subject, text, html, idempotencyKey }) {
      assertPrintableValue(to, "Email recipient");
      assertPrintableValue(subject, "Email subject");
      assertPrintableValue(idempotencyKey, "Email idempotency key");
      // Only the approved plain-text template body is printed. The HTML variant
      // is accepted for interface parity but never logged, and no credential,
      // ciphertext, or internal identifier is ever emitted.
      const body =
        typeof text === "string" && text.trim().length > 0
          ? text
          : typeof html === "string" && html.trim().length > 0
            ? "[no plain-text body available for this template]"
            : "";
      if (body.length === 0) {
        throw new EmailProviderError({
          category: "provider_rejected",
          code: "empty_email_body",
          retryable: false,
        });
      }
      logger.info(
        [
          "",
          BORDER,
          "COSMIC BEAUTY — LOCAL EMAIL PREVIEW",
          `To: ${to}`,
          `Subject: ${subject}`,
          "",
          body,
          BORDER,
          "",
        ].join("\n")
      );
      // A local, clearly non-Resend identifier keeps the accepted-state
      // contract satisfied so the worker does not retry this delivery. The key
      // is hashed because idempotency keys may be longer than the 120-character
      // provider_message_id column; the digest stays deterministic and unique.
      const digest = createHash("sha256")
        .update(idempotencyKey, "utf8")
        .digest("hex");
      return { providerMessageId: `console/${digest}` };
    },

    verifyWebhook() {
      // The console provider has no provider-side webhooks to authenticate.
      throw new EmailProviderError({
        category: "provider_rejected",
        code: "webhooks_unsupported",
        retryable: false,
      });
    },
  };

  return assertEmailProviderAdapter(adapter);
}
