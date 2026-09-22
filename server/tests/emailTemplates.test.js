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
  order_confirmation: {
    recipientName: "Synthetic Customer",
    orderReference: "CB-0123456789ABCDEFGHJK",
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

test("all approved transactional templates produce semantic v2 HTML and plain text", () => {
  assert.equal(EMAIL_MESSAGE_TYPES.length, 7);
  for (const messageType of EMAIL_MESSAGE_TYPES) {
    assert.match(
      getEmailTemplateKey(messageType),
      messageType === "order_confirmation" ? /-v3$/ : /-v2$/
    );
    const rendered = renderEmailTemplate(
      messageType,
      PAYLOADS[messageType],
      getEmailTemplateKey(messageType).replace(/-v3$/, "-v2")
    );
    assert.equal(typeof rendered.subject, "string");
    assert.match(rendered.html, /Cosmic Beauty/);
    assert.match(rendered.text, /Cosmic Beauty/);
    assert.match(rendered.html, /<!doctype html>/i);
    assert.match(rendered.html, /<html lang="en">/);
    assert.match(rendered.html, /name="viewport"/);
    assert.match(rendered.html, /max-width:600px/);
    assert.doesNotMatch(rendered.html, /<(?:img|script|iframe|link)\b/i);
    assert.doesNotMatch(rendered.html, /animation:|@font-face/i);
  }
});

test("stored v1 keys retain complete legacy rendering", () => {
  for (const messageType of EMAIL_MESSAGE_TYPES) {
    const legacyKey = getEmailTemplateKey(messageType).replace(
      /-v[23]$/,
      "-v1"
    );
    const rendered = renderEmailTemplate(
      messageType,
      PAYLOADS[messageType],
      legacyKey
    );
    assert.match(rendered.html, /<h1>/);
    assert.match(rendered.text, /Cosmic Beauty/);
    assert.doesNotMatch(rendered.html, /<!doctype html>/i);
  }
});

test("stored template keys must match their message type", () => {
  assert.throws(
    () =>
      renderEmailTemplate(
        "admin_account_setup",
        PAYLOADS.admin_account_setup,
        "admin-password-reset-v2"
      ),
    /template key is invalid/
  );
});

test("v2 password templates include accessible actions and visible fallback URLs", () => {
  for (const messageType of ["admin_account_setup", "admin_password_reset"]) {
    const rendered = renderEmailTemplate(messageType, PAYLOADS[messageType]);
    assert.match(rendered.html, /min-height:44px/);
    assert.match(rendered.html, /copy and paste this link/i);
    assert.ok(rendered.html.split(PAYLOADS[messageType].actionUrl).length >= 3);
    assert.match(rendered.text, new RegExp(PAYLOADS[messageType].actionUrl));
  }
});

test("setup wording is role-neutral while password reset wording is unchanged", () => {
  const setup = renderEmailTemplate(
    "admin_account_setup",
    PAYLOADS.admin_account_setup
  );
  assert.equal(setup.subject, "Set up your Cosmic Beauty password");
  assert.match(setup.html, />Set up your password<\/h1>/);
  assert.match(setup.text, /Your Cosmic Beauty account is ready\./);

  const reset = renderEmailTemplate(
    "admin_password_reset",
    PAYLOADS.admin_password_reset
  );
  assert.equal(reset.subject, "Reset your Cosmic Beauty Admin password");
  assert.match(reset.html, />Reset your password<\/h1>/);
  assert.match(
    reset.text,
    /A password reset was requested for your Cosmic Beauty Admin account\./
  );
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
