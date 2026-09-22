import assert from "node:assert/strict";
import test from "node:test";
import { orderConfirmationSnapshot } from "../utils/orderConfirmationSnapshot.js";
import {
  escapeEmailHtml,
  getEmailTemplateKey,
  renderEmailTemplate,
} from "../utils/emailTemplates.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";

function snapshot() {
  return orderConfirmationSnapshot({
    clientUrl: "https://shop.example.test",
    publicApiUrl: "https://api.example.test",
    customer: {
      fullName: "Guest Customer",
      phone: "70123456",
      address: "Main Street 10",
      area: "Beirut",
    },
    createdOrder: {
      trackingId: "CB-0123456789ABCDEFGHJKM",
      orderNumber: "12",
      placedAt: "2026-09-09T12:00:00.000Z",
    },
    deliveryArea: "beirut",
    subtotalCents: 4000,
    deliveryFeeCents: 500,
    totalCents: 4500,
    lines: [
      {
        product: { name: "Rose tint" },
        item: { quantity: 2 },
        cart: {
          selections: [],
          unitPriceCents: 2000,
          lineTotalCents: 4000,
          product: {
            primaryImage: {
              id: "30000000-0000-4000-8000-000000000001",
              version: 2,
            },
          },
        },
        components: [],
      },
    ],
  });
}

test("v3 renders simple products with matching HTML/text detail and ignores summary", () => {
  const payload = snapshot();
  payload.summary = "LEGACY_ONLY";
  const rendered = renderEmailTemplate("order_confirmation", payload);
  assert.equal(
    getEmailTemplateKey("order_confirmation"),
    "order-confirmation-v3"
  );
  for (const value of [
    "Thank you for your order",
    "Guest Customer",
    payload.orderReference,
    "Order number: 012",
    "9 Sep 2026, 3:00 PM",
    "Placed",
    "Cash on Delivery",
    "Rose tint",
    "Quantity: 2",
    "Unit price: USD 20.00",
    "Line total: USD 40.00",
    "Subtotal: USD 40.00",
    "Delivery fee: USD 5.00",
    "Total: USD 45.00",
    "Main Street 10",
    "Inside Beirut",
    "70123456",
    "Track your order",
    "checkout phone number",
  ]) {
    assert.ok(
      rendered.html
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .includes(value),
      value
    );
    assert.ok(rendered.text.includes(value), value);
  }
  assert.doesNotMatch(JSON.stringify(rendered), /LEGACY_ONLY/);
  assert.doesNotMatch(JSON.stringify(rendered), /Asia\/Beirut/);
  assert.match(rendered.html, /<img .*width="72" height="72">/);
  assert.ok(
    rendered.html.includes(
      `src="${escapeEmailHtml(payload.items[0].thumbnailUrl)}"`
    )
  );
  assert.doesNotMatch(rendered.html, />Order received</);
  delete payload.summary;
  assert.deepEqual(
    renderEmailTemplate("order_confirmation", payload),
    rendered
  );
});

test("v3 renders multiple items, variant options and selected set component details", () => {
  const payload = snapshot();
  payload.items[0].selections = [
    { optionName: "Shade", value: "Rose" },
    { optionName: "Size", value: "Full" },
  ];
  payload.items.push({
    name: "Custom duo",
    selections: [],
    quantity: 1,
    unitPriceCents: 3000,
    lineTotalCents: 3000,
    thumbnailUrl: null,
    components: [
      {
        name: "Lip oil",
        selections: [{ optionName: "Finish", value: "Glossy" }],
        quantityPerSet: 2,
        quantity: 2,
        groupName: "Choose oils",
      },
    ],
  });
  payload.subtotalCents = 7000;
  payload.totalCents = 7500;
  const rendered = renderEmailTemplate("order_confirmation", payload);
  for (const value of [
    "Shade: Rose",
    "Size: Full",
    "Custom duo",
    "Includes: Lip oil (Choose oils)",
    "Finish: Glossy",
    "Per set: 2; total quantity: 2",
    "Total: USD 75.00",
  ]) {
    assert.ok(
      rendered.html
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .includes(value)
    );
    assert.ok(rendered.text.includes(value));
  }
  assert.equal((rendered.html.match(/<img /g) || []).length, 1);
  assert.match(rendered.html, /Shade: Rose · Size: Full/);
});

test("missing thumbnails remain complete and readable", () => {
  const payload = snapshot();
  payload.items[0].thumbnailUrl = null;
  const rendered = renderEmailTemplate("order_confirmation", payload);
  assert.doesNotMatch(rendered.html, /<img/);
  assert.match(rendered.html, /Rose tint/);
  assert.match(rendered.text, /Line total: USD 40.00/);
});

test("v3 uses a fluid table layout with mobile spacing and a conservative-email fallback", () => {
  const { html } = renderEmailTemplate("order_confirmation", snapshot());
  assert.match(html, /max-width:640px/);
  assert.match(html, /\[if mso\]/);
  assert.match(html, /width="640"/);
  assert.match(html, /max-width:480px/);
  assert.match(html, /padding:16px 14px!important/);
  assert.match(
    html,
    /email-shell\{width:100%!important;max-width:100%!important\}/
  );
  assert.match(html, /table-layout:fixed/);
  assert.match(html, /box-sizing:border-box/);
  assert.match(html, /font-size:32px/);
  assert.match(html, /email-heading\{font-size:26px!important/);
  assert.match(
    html,
    /product-thumbnail\{width:48px!important;height:48px!important\}/
  );
  assert.match(html, /bgcolor="#713a66"/);
  assert.doesNotMatch(
    html,
    /copy this link|https:\/\/shop\.example\.test\/track-order<\/p>/
  );
  for (const table of html.matchAll(/<table\b[^>]*>/g))
    assert.match(table[0], /role="presentation"/);
  assert.doesNotMatch(
    html,
    /display:\s*(?:grid|flex)|<script|<svg|<link|@font-face|background-image/i
  );
});

test("long names and addresses, free delivery and blocked images retain all essential information", () => {
  const payload = snapshot();
  payload.items[0].name =
    "Long product name with shade and collection details ".repeat(5);
  payload.delivery.address =
    "Apartment 12, Cedar Building, long street and delivery directions ".repeat(
      5
    );
  payload.deliveryFeeCents = 0;
  payload.totalCents = payload.subtotalCents;
  const { html, text } = renderEmailTemplate("order_confirmation", payload);
  const imagesBlocked = html.replace(/<img\b[^>]*>/g, "");
  for (const value of [
    payload.items[0].name.trim(),
    payload.delivery.address.trim(),
    "Quantity: 2",
    "Line total: USD 40.00",
    payload.orderReference,
    payload.delivery.phone,
    payload.trackingUrl,
  ]) {
    assert.ok(imagesBlocked.includes(value), value);
    assert.ok(text.includes(value), value);
  }
  assert.match(text, /Delivery fee: USD 0\.00/);
  assert.ok(
    html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .includes("Delivery fee: USD 0.00")
  );
  assert.match(html, /overflow-wrap:anywhere;word-break:break-word/);
  payload.items[0].thumbnailUrl = null;
  const noImage = renderEmailTemplate("order_confirmation", payload);
  assert.doesNotMatch(noImage.html, /<img|width="84"/);
  assert.equal(noImage.text, text);
});

test("customer, item, option, component, group and address text cannot introduce HTML", () => {
  const payload = snapshot();
  const hostile = '<img src=x onerror="alert(1)">&';
  payload.recipientName = hostile;
  for (const key of Object.keys(payload.delivery))
    payload.delivery[key] = hostile;
  payload.items[0].name = hostile;
  payload.items[0].selections = [{ optionName: hostile, value: hostile }];
  payload.items[0].components = [
    {
      name: hostile,
      groupName: hostile,
      quantity: 1,
      quantityPerSet: 1,
      selections: [{ optionName: hostile, value: hostile }],
    },
  ];
  const rendered = renderEmailTemplate("order_confirmation", payload);
  assert.ok(!rendered.html.includes(hostile));
  assert.ok(rendered.html.includes(`alt="${escapeEmailHtml(hostile)}"`));
  assert.ok(rendered.text.includes(hostile));
  assert.equal((rendered.html.match(/<img /g) || []).length, 1);
});

test("tracking uses the snapshot's trusted page URL without identifying URL data", () => {
  const payload = snapshot();
  assert.equal(payload.trackingUrl, "https://shop.example.test/track-order");
  const rendered = renderEmailTemplate("order_confirmation", payload);
  const links = [...rendered.html.matchAll(/href="([^"]+)"/g)].map(
    (match) => match[1]
  );
  assert.deepEqual(links, [payload.trackingUrl]);
  // Desktop and mobile each show the reference once, only near the top.
  assert.equal(rendered.html.split(payload.orderReference).length - 1, 2);
  assert.ok(
    !rendered.html
      .slice(rendered.html.indexOf("Follow your order"))
      .includes(payload.orderReference)
  );
  assert.doesNotMatch(
    rendered.html.replace(/<[^>]*>/g, " "),
    /https:\/\/shop\.example\.test\/track-order/
  );
  for (const bad of [
    "javascript:alert(1)",
    "https://shop.example.test/track-order?phone=70123456",
    "https://shop.example.test/track-order#token=x",
    "https://user:secret@shop.example.test/track-order",
    "https://shop.example.test/admin",
  ]) {
    assert.throws(() =>
      renderEmailTemplate("order_confirmation", {
        ...payload,
        trackingUrl: bad,
      })
    );
  }
});

test("mobile structure keeps options, component quantities and distinct delivery information", () => {
  const payload = snapshot();
  payload.items[0].selections = [{ optionName: "Shade", value: "Rose <pink>" }];
  payload.items[0].components = [
    {
      name: "Lip oil",
      groupName: "Choose oils",
      selections: [{ optionName: "Finish", value: "Glossy" }],
      quantityPerSet: 1,
      quantity: 2,
    },
  ];
  payload.delivery.address = "12 Cedar Street, Hamra, Beirut";
  payload.delivery.area = "Hamra, Beirut";
  const { html, text } = renderEmailTemplate("order_confirmation", payload);
  const mobile = [
    ...html.matchAll(/<!--\[if !mso\]><!-->([\s\S]*?)<!--<!\[endif\]-->/g),
  ]
    .map((match) => match[1])
    .join("");
  assert.match(mobile, /Order #012 · 9 Sep 2026, 3:00 PM/);
  assert.match(mobile, /Tracking: CB-/);
  assert.match(mobile, /Qty 2 · USD 20.00/);
  assert.match(mobile, /Total: USD 40.00/);
  assert.match(
    mobile,
    /Lip oil \(Choose oils\) — Finish: Glossy · Qty 2 \(1 per set\)/
  );
  assert.match(mobile, /12 Cedar Street, Hamra, Beirut, Inside Beirut/);
  assert.doesNotMatch(mobile, /Hamra, Beirut, Hamra/);
  assert.match(html, /Shade: Rose &lt;pink&gt;/);
  assert.match(
    text,
    /Quantity: 2\nUnit price: USD 20.00\nLine total: USD 40.00/
  );
  assert.match(text, /Per set: 1; total quantity: 2/);
  payload.delivery.address = "12 Beirut Road";
  payload.delivery.area = "Beirut";
  assert.match(
    renderEmailTemplate("order_confirmation", payload).html,
    /12 Beirut Road, Beirut, Inside Beirut/
  );
});

test("thumbnail URLs must retain the public thumbnail route shape", () => {
  for (const bad of [
    "javascript:alert(1)",
    "https://bucket.r2.test/private.webp",
    "https://api.example.test/api/admin/images/x",
    snapshot().items[0].thumbnailUrl + "&token=secret",
  ]) {
    const payload = snapshot();
    payload.items[0].thumbnailUrl = bad;
    assert.throws(() => renderEmailTemplate("order_confirmation", payload));
  }
});

test("renderer ignores private extras and never dumps its payload", () => {
  const payload = snapshot();
  const extra = {
    id: "PRIVATE_UUID",
    sku: "PRIVATE_SKU",
    storage_key: "PRIVATE_STORAGE",
    inventory_status: "PRIVATE_INVENTORY",
    admin: "PRIVATE_ADMIN",
    provider: "PRIVATE_PROVIDER",
    notes: "PRIVATE_NOTES",
  };
  Object.assign(payload, extra);
  Object.assign(payload.items[0], extra);
  Object.assign(payload.delivery, extra);
  assert.doesNotMatch(
    JSON.stringify(renderEmailTemplate("order_confirmation", payload)),
    /PRIVATE_/
  );
});

test("queued v1/v2 confirmations still render their original summary-only payload", () => {
  const old = {
    recipientName: "Guest",
    orderReference: "CB-REFERENCE",
    summary: "Legacy summary",
  };
  for (const version of [1, 2]) {
    const rendered = renderEmailTemplate(
      "order_confirmation",
      old,
      `order-confirmation-v${version}`
    );
    assert.equal(rendered.subject, "Cosmic Beauty order CB-REFERENCE received");
    assert.equal(
      rendered.text,
      "Hello Guest,\n\nWe received order CB-REFERENCE.\nLegacy summary\n\nCosmic Beauty"
    );
    assert.match(rendered.html, /Legacy summary/);
    assert.doesNotMatch(rendered.html, /<img|Track your order/);
  }
  assert.throws(() => renderEmailTemplate("order_confirmation", old));
});

test("enqueue selects v3 and encrypts the structured payload on the supplied transaction", async () => {
  const crypto = createEmailPayloadCrypto(
    Buffer.alloc(32, 9).toString("base64")
  );
  const payload = snapshot();
  let values;
  const service = createEmailDeliveryService({
    pool: {
      connect() {
        throw new Error("unexpected connection");
      },
    },
    emailProvider: {
      send() {
        throw new Error("must not send");
      },
    },
    payloadCrypto: crypto,
  });
  await service.enqueue(
    {
      query: async (_sql, parameters) => {
        values = parameters;
        return { rowCount: 1, rows: [{ id: parameters[0], state: "pending" }] };
      },
    },
    {
      messageType: "order_confirmation",
      recipientEmail: "guest@example.test",
      templateData: payload,
      deduplicationKey: "order-confirmation/synthetic",
    }
  );
  assert.equal(values[2], "order-confirmation-v3");
  const decrypted = crypto.decrypt(
    {
      ciphertext: values[4],
      iv: values[5],
      authTag: values[6],
      payloadVersion: values[7],
    },
    { deliveryId: values[0], templateKey: values[2] }
  );
  assert.deepEqual(decrypted.templateData, payload);
  assert.doesNotMatch(JSON.stringify(values), /Guest Customer|Main Street/);
});
