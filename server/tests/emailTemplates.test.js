import assert from "node:assert/strict";
import test from "node:test";
import {
  EMAIL_MESSAGE_TYPES,
  escapeEmailHtml,
  getEmailTemplateKey,
  renderEmailTemplate,
} from "../utils/emailTemplates.js";

const PAYLOADS = {
  admin_account_setup: {
    recipientName: "Synthetic Admin",
    actionUrl: "https://example.test/admin/setup-password#token=synthetic",
  },
  admin_password_reset: {
    recipientName: "Synthetic Staff",
    actionUrl: "https://example.test/admin/reset-password#token=synthetic",
  },
  customer_order_placed: {
    recipientName: "Synthetic Customer",
    orderReference: "ORDER-TEST",
    summary: "One synthetic item.",
  },
  customer_order_cancelled: {
    recipientName: "Synthetic Customer",
    orderReference: "ORDER-TEST",
  },
  customer_refund_completed: {
    recipientName: "Synthetic Customer",
    orderReference: "ORDER-TEST",
    refundSummary: "Synthetic refund summary.",
  },
  internal_new_order: {
    recipientName: "Cosmic Beauty Team",
    orderReference: "ORDER-TEST",
    summary: "Synthetic internal summary.",
  },
};

test("all approved transactional templates produce HTML and plain text", () => {
  assert.equal(EMAIL_MESSAGE_TYPES.length, 6);
  for (const messageType of EMAIL_MESSAGE_TYPES) {
    assert.match(getEmailTemplateKey(messageType), /-v1$/);
    const rendered = renderEmailTemplate(messageType, PAYLOADS[messageType]);
    assert.equal(typeof rendered.subject, "string");
    assert.match(rendered.html, /Cosmic Beauty/);
    assert.match(rendered.text, /Cosmic Beauty/);
  }
});

test("template values are escaped and never become message headers", () => {
  const rendered = renderEmailTemplate("customer_order_placed", {
    recipientName: '<script>alert("x")</script>',
    orderReference: "ORDER-TEST",
    summary: "<b>unsafe</b>",
  });
  assert.doesNotMatch(rendered.html, /<script>|<b>/);
  assert.match(rendered.html, /&lt;script&gt;/);
  assert.equal(escapeEmailHtml("<&\"'"), "&lt;&amp;&quot;&#39;");
});

test("templates reject unknown types and incomplete payloads", () => {
  assert.throws(() => getEmailTemplateKey("unknown"), /invalid/);
  assert.throws(
    () => renderEmailTemplate("admin_password_reset", {}),
    /recipientName/
  );
});
