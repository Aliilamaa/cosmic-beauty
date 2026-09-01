import assert from "node:assert/strict";
import test from "node:test";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";
import {
  EMAIL_MESSAGE_TYPES,
  getEmailTemplateKey,
  renderEmailTemplate,
} from "../utils/emailTemplates.js";

const payloadCrypto = createEmailPayloadCrypto(
  Buffer.alloc(32, 7).toString("base64")
);

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

test("the two Order emails occupy distinct deduplication namespaces", () => {
  // deduplication_key is char(64) NOT NULL UNIQUE -- globally unique, NOT
  // scoped by message_type. The customer and internal messages for the SAME
  // Order must therefore hash to different keys or one would silently
  // suppress the other.
  const customer = payloadCrypto.deduplicationKey(
    `order-confirmation/${ORDER_ID}`
  );
  const internal = payloadCrypto.deduplicationKey(
    `internal-new-order/${ORDER_ID}`
  );
  assert.notEqual(customer, internal);
  assert.equal(customer.length, 64);
  assert.equal(internal.length, 64);

  // Each key is stable, so a replay reproduces it exactly and collides with
  // itself under ON CONFLICT DO NOTHING.
  assert.equal(
    payloadCrypto.deduplicationKey(`internal-new-order/${ORDER_ID}`),
    internal
  );
  // Different Orders never share a key.
  assert.notEqual(
    payloadCrypto.deduplicationKey(
      "internal-new-order/22222222-2222-4222-8222-222222222222"
    ),
    internal
  );
});

test("internal_new_order is an accepted message type with its own template", () => {
  assert.ok(EMAIL_MESSAGE_TYPES.includes("internal_new_order"));
  assert.equal(
    getEmailTemplateKey("internal_new_order"),
    "internal-new-order-v2"
  );
  assert.notEqual(
    getEmailTemplateKey("internal_new_order"),
    getEmailTemplateKey("order_confirmation")
  );
});

test("the internal notification escapes customer data in HTML and text", () => {
  const rendered = renderEmailTemplate("internal_new_order", {
    recipientName: "Cosmic Beauty",
    orderReference: "CB-0123456789ABCDEFGHJK",
    summary: [
      "Placed: 2026-09-01T10:00:00.000Z",
      'Customer: <img src=x onerror="alert(1)"> · 70123456',
      "Delivery: Inside Beirut — 12 Cedar Street",
      "1 × Moon Serum (Size = 50 ml)   USD 25.00",
      "Total: USD 30.00",
      "Payment: Cash on Delivery",
    ].join("\n"),
  });

  assert.match(rendered.subject, /New Cosmic Beauty order CB-/);
  // Customer-controlled markup is neutralised, never emitted as HTML.
  assert.ok(!rendered.html.includes("<img src=x"));
  assert.ok(!rendered.html.includes('onerror="alert(1)"'));
  assert.match(rendered.html, /&lt;img/);
  // The plain-text alternative exists and carries the operational detail.
  assert.match(rendered.text, /Moon Serum/);
  assert.match(rendered.text, /Total: USD 30\.00/);
  assert.match(rendered.text, /Payment: Cash on Delivery/);
  // Internal identifiers never appear in a business notification.
  assert.ok(!rendered.html.includes(ORDER_ID));
  assert.ok(!rendered.text.includes(ORDER_ID));
});

test("the internal notification refuses to render without its Order context", () => {
  // A missing reference or summary is a programming error, not something to
  // paper over with an empty email.
  assert.throws(() =>
    renderEmailTemplate("internal_new_order", {
      recipientName: "Cosmic Beauty",
      summary: "x",
    })
  );
  assert.throws(() =>
    renderEmailTemplate("internal_new_order", {
      recipientName: "Cosmic Beauty",
      orderReference: "CB-0123456789ABCDEFGHJK",
    })
  );
});

test("the recipient fingerprint distinguishes the private address", () => {
  // The outbox stores only a fingerprint plus the encrypted payload, so a
  // private recipient is never persisted in plaintext.
  const configured = payloadCrypto.fingerprint("private@example.test");
  assert.notEqual(configured, payloadCrypto.fingerprint("guest@example.test"));
  assert.equal(configured, payloadCrypto.fingerprint("private@example.test"));
  assert.ok(!configured.includes("private@example.test"));
});
