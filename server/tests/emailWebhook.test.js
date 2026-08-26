import assert from "node:assert/strict";
import test from "node:test";
import { createEmailWebhookController } from "../controllers/emailWebhookController.js";

function responseRecorder() {
  return {
    statusCode: null,
    body: null,
    status(value) {
      this.statusCode = value;
      return this;
    },
    json(value) {
      this.body = value;
    },
  };
}

test("webhook verifies the raw payload before recording a sanitized event", async () => {
  const calls = [];
  const controller = createEmailWebhookController({
    emailProvider: {
      verifyWebhook(input) {
        calls.push(["verify", input]);
        return {
          type: "email.delivered",
          created_at: "2026-08-26T10:00:00.000Z",
          data: { email_id: "provider-message" },
        };
      },
    },
    emailDeliveryService: {
      async recordWebhook(input) {
        calls.push(["record", input]);
        return { accepted: true };
      },
    },
  });
  const response = responseRecorder();
  await controller.receive(
    {
      body: Buffer.from('{"type":"email.delivered"}'),
      get(name) {
        return {
          "svix-id": "event-id",
          "svix-timestamp": "timestamp",
          "svix-signature": "signature",
        }[name];
      },
    },
    response,
    (error) => {
      throw error;
    }
  );
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { received: true });
  assert.equal(calls[0][0], "verify");
  assert.equal(calls[1][0], "record");
  assert.equal(calls[1][1].eventId, "event-id");
});

test("webhook rejects missing or invalid signatures before delivery state access", async () => {
  let recorded = false;
  const controller = createEmailWebhookController({
    emailProvider: {
      verifyWebhook() {
        throw new Error("invalid signature");
      },
    },
    emailDeliveryService: {
      async recordWebhook() {
        recorded = true;
      },
    },
  });
  for (const headers of [
    {},
    { "svix-id": "id", "svix-timestamp": "time", "svix-signature": "bad" },
  ]) {
    let failure;
    await controller.receive(
      {
        body: Buffer.from("{}"),
        get: (name) => headers[name],
      },
      responseRecorder(),
      (error) => {
        failure = error;
      }
    );
    assert.equal(failure.status, 400);
    assert.equal(failure.code, "INVALID_WEBHOOK");
  }
  assert.equal(recorded, false);
});

test("a supported webhook unmatched during provider acceptance requests retry", async () => {
  const controller = createEmailWebhookController({
    emailProvider: {
      verifyWebhook() {
        return {
          type: "email.sent",
          created_at: "2026-08-26T10:00:00.000Z",
          data: { email_id: "not-committed-yet" },
        };
      },
    },
    emailDeliveryService: {
      async recordWebhook() {
        return { accepted: false, reason: "unmatched" };
      },
    },
  });
  let failure;
  await controller.receive(
    {
      body: Buffer.from("{}"),
      get: (name) =>
        ({
          "svix-id": "event-id",
          "svix-timestamp": "time",
          "svix-signature": "signature",
        })[name],
    },
    responseRecorder(),
    (error) => {
      failure = error;
    }
  );
  assert.equal(failure.status, 503);
  assert.equal(failure.code, "WEBHOOK_RETRY");
});
