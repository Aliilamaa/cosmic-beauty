import assert from "node:assert/strict";
import test from "node:test";
import { createResendEmailProvider } from "../services/resendEmailProvider.js";

const CONFIG = {
  apiKey: "synthetic-api-key",
  fromName: "Cosmic Beauty",
  fromAddress: "notifications@example.test",
  replyToAddress: "support@example.test",
  webhookSigningSecret: "synthetic-webhook-secret",
};

test("Resend provider sends the exact safe contract and idempotency key", async () => {
  let request;
  const provider = createResendEmailProvider({
    ...CONFIG,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ id: "provider-message" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    resendClient: { webhooks: { verify: () => ({}) } },
  });
  assert.deepEqual(
    await provider.send({
      to: "recipient@example.test",
      subject: "Synthetic subject",
      html: "<p>Synthetic</p>",
      text: "Synthetic",
      idempotencyKey: "email/synthetic-delivery",
    }),
    { providerMessageId: "provider-message" }
  );
  assert.equal(request.url, "https://api.resend.com/emails");
  assert.equal(
    request.options.headers["Idempotency-Key"],
    "email/synthetic-delivery"
  );
  assert.equal(
    request.options.headers.Authorization,
    "Bearer synthetic-api-key"
  );
  assert.deepEqual(JSON.parse(request.options.body), {
    from: "Cosmic Beauty <notifications@example.test>",
    to: ["recipient@example.test"],
    reply_to: "support@example.test",
    subject: "Synthetic subject",
    html: "<p>Synthetic</p>",
    text: "Synthetic",
  });
});

test("Resend provider classifies retryable and permanent errors without details", async () => {
  for (const [status, name, retryable] of [
    [429, "rate_limit_exceeded", true],
    [503, "internal_server_error", true],
    [422, "invalid_from_address", false],
  ]) {
    const provider = createResendEmailProvider({
      ...CONFIG,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ name, message: "private provider detail" }),
          { status, headers: { "Content-Type": "application/json" } }
        ),
      resendClient: { webhooks: { verify: () => ({}) } },
    });
    await assert.rejects(
      provider.send({
        to: "recipient@example.test",
        subject: "Synthetic",
        html: "Synthetic",
        text: "Synthetic",
        idempotencyKey: "email/synthetic",
      }),
      (error) => {
        assert.equal(error.retryable, retryable);
        assert.equal(error.code, name);
        assert.doesNotMatch(error.message, /private|recipient|example/i);
        return true;
      }
    );
  }
});

test("Resend provider bounds timeouts and delegates signed webhook verification", async () => {
  let verified;
  const provider = createResendEmailProvider({
    ...CONFIG,
    timeoutMilliseconds: 5,
    fetchImpl: async (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    resendClient: {
      webhooks: {
        verify(input) {
          verified = input;
          return { type: "email.sent" };
        },
      },
    },
  });
  await assert.rejects(
    provider.send({
      to: "recipient@example.test",
      subject: "Synthetic",
      html: "Synthetic",
      text: "Synthetic",
      idempotencyKey: "email/synthetic",
    }),
    (error) => error.category === "timeout" && error.retryable
  );
  assert.deepEqual(
    provider.verifyWebhook({
      payload: "{}",
      eventId: "event-id",
      timestamp: "123",
      signature: "signature",
    }),
    { type: "email.sent" }
  );
  assert.deepEqual(verified, {
    payload: "{}",
    headers: { id: "event-id", timestamp: "123", signature: "signature" },
    webhookSecret: "synthetic-webhook-secret",
  });
});

test("Resend provider rejects header injection before network access", async () => {
  let fetched = false;
  const provider = createResendEmailProvider({
    ...CONFIG,
    fetchImpl: async () => {
      fetched = true;
    },
    resendClient: { webhooks: { verify: () => ({}) } },
  });
  await assert.rejects(
    provider.send({
      to: "recipient@example.test\nBcc:other@example.test",
      subject: "Synthetic",
      html: "Synthetic",
      text: "Synthetic",
      idempotencyKey: "email/synthetic",
    }),
    /invalid/
  );
  assert.equal(fetched, false);
});
