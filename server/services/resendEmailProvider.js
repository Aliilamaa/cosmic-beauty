import { Resend } from "resend";
import {
  assertEmailProviderAdapter,
  EmailProviderError,
} from "./emailProviderAdapter.js";

const RESEND_EMAIL_ENDPOINT = "https://api.resend.com/emails";
const MAX_RESPONSE_BYTES = 64 * 1024;
const RETRYABLE_CODES = new Set([
  "application_error",
  "concurrent_idempotent_requests",
  "internal_server_error",
  "rate_limit_exceeded",
]);
/* Authoritative over RETRYABLE_CODES and over the status rules: the same
   idempotency key was replayed with a different payload, so resending the
   unchanged request can never succeed and the retry ladder would only delay a
   certain failure. */
const TERMINAL_CODES = new Set(["invalid_idempotent_request"]);
/* A deliberately narrow set of stable Node/OpenSSL certificate codes. A broken
   chain needs an operator, not five retries over eight hours. Everything
   outside this set stays a retryable network failure -- no message matching and
   no homemade TLS classifier. */
const TLS_FAILURE_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
const MAX_CAUSE_DEPTH = 3;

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

function failure(category, code, retryable) {
  return new EmailProviderError({ category, code, retryable });
}

const timeoutFailure = () => failure("timeout", null, true);
const networkFailure = () => failure("network", null, true);
// The raw OpenSSL code is never propagated; one fixed code names the condition.
const tlsFailure = () =>
  failure("provider_configuration", "tls_certificate_invalid", false);
// A 2xx whose body cannot prove success. Retryable because the provider may
// genuinely have accepted the message and the retry reuses the same key.
const invalidResponseFailure = (code) =>
  failure("provider_unavailable", code, true);

/* Classification for a response whose status is known. Precedence is
   TERMINAL_CODES, then RETRYABLE_CODES, then the status rules -- which is why
   409 is never retryable by status alone and depends on its provider code. */
function statusFailure(status, providerCode) {
  const code =
    typeof providerCode === "string" &&
    providerCode.length > 0 &&
    providerCode.length <= 80
      ? providerCode
      : null;
  let retryable;
  if (code !== null && TERMINAL_CODES.has(code)) {
    retryable = false;
  } else if (code !== null && RETRYABLE_CODES.has(code)) {
    retryable = true;
  } else {
    retryable = status === 408 || status === 429 || status >= 500;
  }
  const category =
    status === 429
      ? "rate_limited"
      : retryable
        ? "provider_unavailable"
        : "provider_rejected";
  return failure(category, code, retryable);
}

function hasTlsFailureCode(error) {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth += 1) {
    if (
      typeof current.code === "string" &&
      TLS_FAILURE_CODES.has(current.code)
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/* One absolute window for the whole provider operation: request, headers, body
   consumption, parsing and validation. The timer aborts the request
   cooperatively AND rejects an independent promise, so a transport that ignores
   the signal loses the race instead of hanging forever. */
function createOperationDeadline(milliseconds) {
  const controller = new AbortController();
  const deadlineAt = performance.now() + milliseconds;
  let fired = false;
  let expire;
  const expired = new Promise((_resolve, reject) => {
    expire = reject;
  });
  // The operation winning the race must not surface as an unhandled rejection.
  expired.catch(() => {});
  const timer = setTimeout(() => {
    fired = true;
    controller.abort();
    expire(timeoutFailure());
  }, milliseconds);
  timer.unref?.();
  return {
    signal: controller.signal,
    /* Monotonic as well as timer-driven: a long synchronous parse can carry the
       operation past the deadline without the timer callback having run yet. */
    get expired() {
      return fired || performance.now() >= deadlineAt;
    },
    race(promise) {
      // A late rejection, after the deadline already won, is observed here.
      promise.catch(() => {});
      return Promise.race([promise, expired]);
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}

/* Bounded consumption: never response.json()/text(), never more than
   MAX_RESPONSE_BYTES accumulated, and never a drain of the remainder merely to
   discover the body was oversized. Rejects only on a genuine stream/transport
   failure, which the caller must distinguish from malformed content. */
async function readBoundedBody(response) {
  const stream = response.body;
  if (!stream || typeof stream.getReader !== "function") {
    return { text: "", truncated: false };
  }
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (total + chunk.byteLength > MAX_RESPONSE_BYTES) {
        truncated = true;
        break;
      }
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return { text: Buffer.concat(chunks, total).toString("utf8"), truncated };
}

function declaredLengthExceedsCap(response) {
  const declared = response.headers?.get?.("content-length");
  if (typeof declared !== "string" || declared.length === 0) return false;
  const length = Number(declared);
  return Number.isFinite(length) && length > MAX_RESPONSE_BYTES;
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
      // Validation precedes the deadline so a rejected request allocates no timer.
      assertHeaderValue(to, "Email recipient");
      assertHeaderValue(subject, "Email subject");
      assertHeaderValue(idempotencyKey, "Email idempotency key");

      const deadline = createOperationDeadline(timeoutMilliseconds);
      let response;
      try {
        try {
          response = await deadline.race(
            fetchImpl(RESEND_EMAIL_ENDPOINT, {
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
              signal: deadline.signal,
            })
          );
        } catch (error) {
          if (error instanceof EmailProviderError) throw error;
          if (deadline.expired || deadline.signal.aborted)
            throw timeoutFailure();
          throw hasTlsFailureCode(error) ? tlsFailure() : networkFailure();
        }

        // Oversized by declaration: classify without consuming a single byte.
        if (declaredLengthExceedsCap(response)) {
          if (!response.ok) throw statusFailure(response.status, null);
          throw invalidResponseFailure("provider_response_too_large");
        }

        let body;
        try {
          body = await deadline.race(readBoundedBody(response));
        } catch (error) {
          if (error instanceof EmailProviderError) throw error;
          /* A body transport failure leaves no provider-code evidence, so even a
             permanent-looking status cannot be corroborated -- retry instead of
             trusting a status we could not read the body for. */
          throw networkFailure();
        }

        /* Oversized content is a body-content problem, not a transport failure,
           so a non-2xx keeps its own status classification. */
        if (body.truncated) {
          if (!response.ok) throw statusFailure(response.status, null);
          throw invalidResponseFailure("provider_response_too_large");
        }

        let parsed = null;
        if (body.text.length > 0) {
          try {
            parsed = JSON.parse(body.text);
          } catch {
            parsed = null;
          }
        }

        /* A malformed or empty error body must never erase a known status: a
           permanent 401 stays terminal, a 429 stays retryable. */
        if (!response.ok) {
          const providerCode =
            parsed && typeof parsed.name === "string" ? parsed.name : null;
          throw statusFailure(response.status, providerCode);
        }

        if (
          !parsed ||
          typeof parsed.id !== "string" ||
          parsed.id.length === 0
        ) {
          throw invalidResponseFailure("invalid_provider_response");
        }

        // Success can never be returned once the absolute deadline has passed.
        if (deadline.expired) throw timeoutFailure();
        return { providerMessageId: parsed.id };
      } finally {
        deadline.dispose();
        // Release an unconsumed body on every exit path.
        if (response?.body && !response.body.locked) {
          try {
            response.body.cancel().catch(() => {});
          } catch {
            /* already released */
          }
        }
      }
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
