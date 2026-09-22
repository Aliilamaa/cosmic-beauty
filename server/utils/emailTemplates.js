const V2_TEMPLATE_KEYS = Object.freeze({
  admin_account_setup: "admin-account-setup-v2",
  admin_password_reset: "admin-password-reset-v2",
  customer_order_placed: "customer-order-placed-v2",
  order_confirmation: "order-confirmation-v2",
  customer_order_cancelled: "customer-order-cancelled-v2",
  customer_refund_completed: "customer-refund-completed-v2",
  internal_new_order: "internal-new-order-v2",
});

const TEMPLATE_KEYS = Object.freeze({
  ...V2_TEMPLATE_KEYS,
  order_confirmation: "order-confirmation-v3",
});

const LEGACY_TEMPLATE_KEYS = Object.freeze(
  Object.fromEntries(
    Object.entries(V2_TEMPLATE_KEYS).map(([messageType, templateKey]) => [
      messageType,
      templateKey.replace(/-v2$/, "-v1"),
    ])
  )
);

export const EMAIL_MESSAGE_TYPES = Object.freeze(Object.keys(TEMPLATE_KEYS));

export function escapeEmailHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function required(payload, key) {
  const value = payload?.[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Email template value ${key} is required`);
  }
  return value.trim();
}

function messageV1({ heading, greeting, paragraphs, action = null }) {
  const textParts = [greeting, "", ...paragraphs];
  const htmlParts = [
    `<h1>${escapeEmailHtml(heading)}</h1>`,
    `<p>${escapeEmailHtml(greeting)}</p>`,
    ...paragraphs.map((paragraph) => `<p>${escapeEmailHtml(paragraph)}</p>`),
  ];
  if (action) {
    textParts.push("", `${action.label}: ${action.url}`);
    htmlParts.push(
      `<p><a href="${escapeEmailHtml(action.url)}">${escapeEmailHtml(action.label)}</a></p>`
    );
  }
  textParts.push("", "Cosmic Beauty");
  htmlParts.push("<p>Cosmic Beauty</p>");
  return { text: textParts.join("\n"), html: htmlParts.join("\n") };
}

function messageV2({ heading, greeting, paragraphs, action = null }) {
  const safeHeading = escapeEmailHtml(heading);
  const safeGreeting = escapeEmailHtml(greeting);
  const textParts = [greeting, "", ...paragraphs];
  const content = [
    `<p style="margin:0 0 20px;color:#211a26;font-size:16px;line-height:1.6">${safeGreeting}</p>`,
    ...paragraphs.map(
      (paragraph) =>
        `<p style="margin:0 0 16px;color:#211a26;font-size:16px;line-height:1.6">${escapeEmailHtml(paragraph)}</p>`
    ),
  ];
  if (action) {
    const safeLabel = escapeEmailHtml(action.label);
    const safeUrl = escapeEmailHtml(action.url);
    textParts.push("", `${action.label}: ${action.url}`);
    content.push(
      `<p style="margin:24px 0"><a href="${safeUrl}" style="display:inline-block;min-height:44px;padding:0 20px;border-radius:8px;color:#ffffff;background:#713a66;font-size:16px;font-weight:700;line-height:44px;text-decoration:none">${safeLabel}</a></p>`,
      `<p style="margin:0 0 16px;color:#706774;font-size:14px;line-height:1.5">If the button does not work, copy and paste this link:<br><a href="${safeUrl}" style="color:#54294c;overflow-wrap:anywhere;word-break:break-word">${safeUrl}</a></p>`
    );
  }
  textParts.push("", "Cosmic Beauty");
  const preheader = escapeEmailHtml(paragraphs[0] || heading);
  return {
    text: textParts.join("\n"),
    html: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeHeading}</title>
</head>
<body style="margin:0;padding:0;color:#211a26;background:#f6f1f5;font-family:Arial,sans-serif">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
  <main style="box-sizing:border-box;width:100%;padding:24px 12px">
    <div style="box-sizing:border-box;max-width:600px;margin:0 auto;overflow-wrap:anywhere;border:1px solid #ded6df;border-radius:12px;background:#ffffff">
      <header style="padding:20px 24px;border-bottom:1px solid #ded6df">
        <p style="margin:0;color:#713a66;font-size:18px;font-weight:700">Cosmic Beauty</p>
      </header>
      <section style="padding:28px 24px">
        <h1 style="margin:0 0 20px;color:#211a26;font-size:28px;line-height:1.25">${safeHeading}</h1>
        ${content.join("\n        ")}
      </section>
      <footer style="padding:18px 24px;border-top:1px solid #ded6df;color:#706774;font-size:13px;line-height:1.5">
        Cosmic Beauty
      </footer>
    </div>
  </main>
</body>
</html>`,
  };
}

// v3 consumes only the projected, encrypted checkout snapshot. No lookups.
function orderConfirmationV3(payload) {
  const name = required(payload, "recipientName");
  const reference = required(payload, "orderReference");
  const trackingUrl = new URL(required(payload, "trackingUrl"));
  if (
    !["https:", "http:"].includes(trackingUrl.protocol) ||
    trackingUrl.username ||
    trackingUrl.password ||
    trackingUrl.pathname !== "/track-order" ||
    trackingUrl.search ||
    trackingUrl.hash
  )
    throw new TypeError("Invalid order tracking URL");
  const placedAt = new Date(required(payload, "placedAt"));
  if (!Number.isFinite(placedAt.getTime()))
    throw new TypeError("Invalid order placement date");
  const dateParts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Beirut",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
      .formatToParts(placedAt)
      .filter(({ type }) => type !== "literal")
      .map(({ type, value }) => [type, value])
  );
  const date = `${dateParts.day} ${dateParts.month} ${dateParts.year}, ${dateParts.hour}:${dateParts.minute} ${dateParts.dayPeriod.toUpperCase()}`;
  if (payload.currency !== "USD") throw new TypeError("Invalid order currency");
  const money = (cents) => {
    if (!Number.isSafeInteger(cents) || cents < 0)
      throw new TypeError("Invalid order price");
    return `USD ${(cents / 100).toFixed(2)}`;
  };
  const quantity = (value) => {
    if (!Number.isSafeInteger(value) || value < 1)
      throw new TypeError("Invalid order quantity");
    return value;
  };
  const options = (values) =>
    values.map(
      (value) => `${required(value, "optionName")}: ${required(value, "value")}`
    );
  const text = ["Thank you for your order", `Hello ${name},`, ""];
  const paragraph = (line) =>
    `<p class="email-paragraph" style="margin:0 0 6px;font-size:16px;line-height:1.5;overflow-wrap:anywhere;word-break:break-word">${escapeEmailHtml(line)}</p>`;
  // Outlook and clients without media queries retain the approved desktop content.
  const mobileOnly = (body) =>
    `<!--[if !mso]><!--><div class="mobile-only" style="display:none;max-height:0;overflow:hidden;mso-hide:all">${body}</div><!--<![endif]-->`;
  const responsive = (desktop, mobile) =>
    `<div class="desktop-only">${desktop}</div>${mobileOnly(mobile)}`;
  const html = [
    `<h1 class="email-heading" style="margin:0 0 10px;font-size:32px;line-height:1.2;color:#211a26">Thank you for your order</h1>${paragraph(`Hello ${name},`)}${paragraph("We've received your order and will keep you updated.")}`,
  ];
  // Identical display strings feed HTML and text; only HTML receives markup.
  function section(heading, lines, body = "") {
    text.push(heading, ...lines, "");
    html.push(
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse"><tr><td class="section-cell" style="padding:13px 0;border-bottom:1px solid #e8e0e7"><h2 class="${heading === "Order details" ? "order-details-heading" : "section-heading"}" style="margin:0 0 8px;font-size:20px;line-height:1.3;color:#211a26">${escapeEmailHtml(heading)}</h2>${body || lines.map(paragraph).join("\n")}</td></tr></table>`
    );
  }
  const statusLabel = required(payload, "statusLabel");
  const paymentMethodLabel = required(payload, "paymentMethodLabel");
  const orderDetails = [
    `Tracking reference: ${reference}`,
    ...(payload.displayOrderNumber
      ? [`Order number: ${required(payload, "displayOrderNumber")}`]
      : []),
    `Placed: ${date}`,
    `Status at placement: ${statusLabel}`,
    `Payment method: ${paymentMethodLabel}`,
  ];
  section(
    "Order details",
    orderDetails,
    responsive(
      `<p style="margin:0 0 6px;font-size:17px;line-height:1.4;font-weight:700;color:#713a66;overflow-wrap:anywhere;word-break:break-all">${escapeEmailHtml(orderDetails[0])}</p>${paragraph(orderDetails.slice(1, -2).join(" · "))}`,
      `<p style="margin:0 0 3px;font-size:14px;line-height:1.35">${escapeEmailHtml([...(payload.displayOrderNumber ? [`Order #${required(payload, "displayOrderNumber")}`] : []), date].join(" · "))}</p><p style="margin:0;font-size:13px;line-height:1.3;color:#706774;overflow-wrap:anywhere;word-break:break-word">Tracking: ${escapeEmailHtml(reference)}</p>`
    )
  );
  html.push(
    '<h2 class="items-heading" style="margin:15px 0 0;font-size:22px;line-height:1.3">Your items</h2>'
  );
  if (!Array.isArray(payload.items) || !payload.items.length)
    throw new TypeError("Order items are required");
  for (const item of payload.items) {
    const itemName = required(item, "name");
    let image = "";
    if (item.thumbnailUrl) {
      const url = new URL(item.thumbnailUrl);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.hash ||
        !/^\/api\/storefront\/images\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/thumbnail$/i.test(
          url.pathname
        ) ||
        (url.search && !/^\?v=[1-9]\d*$/.test(url.search))
      )
        throw new TypeError("Invalid order thumbnail URL");
      image = `<img class="product-thumbnail" src="${escapeEmailHtml(url.href)}" alt="${escapeEmailHtml(itemName)}" style="display:block;border:0;border-radius:8px;background:#f6f1f5;color:#706774;font-size:12px;width:72px;height:72px" width="72" height="72">`;
    }
    const selectionLines = options(item.selections);
    const itemQuantity = quantity(item.quantity);
    const unitPrice = money(item.unitPriceCents);
    const lineTotal = money(item.lineTotalCents);
    const lines = [
      ...selectionLines,
      `Quantity: ${itemQuantity}`,
      `Unit price: ${unitPrice}`,
      `Line total: ${lineTotal}`,
    ];
    const componentRows = [];
    const mobileComponents = [];
    for (const component of item.components) {
      const componentName = `Includes: ${required(component, "name")}${component.groupName ? ` (${required(component, "groupName")})` : ""}`;
      const componentOptions = options(component.selections);
      const componentQuantity = `Per set: ${quantity(component.quantityPerSet)}; total quantity: ${quantity(component.quantity)}`;
      lines.push(componentName, ...componentOptions, componentQuantity);
      mobileComponents.push(
        `${required(component, "name")}${component.groupName ? ` (${required(component, "groupName")})` : ""} — ${[
          ...componentOptions,
          `Qty ${quantity(component.quantity)}${component.quantity !== component.quantityPerSet ? ` (${quantity(component.quantityPerSet)} per set)` : ""}`,
        ].join(" · ")}`
      );
      componentRows.push([
        componentName,
        [...componentOptions, componentQuantity].join(" · "),
      ]);
    }
    text.push(itemName, ...lines, "");
    html.push(
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse"><tr><td class="item-cell" style="padding:10px 0;border-bottom:1px solid #e8e0e7"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse"><tr>${image ? `<td class="thumbnail-cell" width="84" valign="top" style="width:84px;padding:0 12px 0 0;vertical-align:top;box-sizing:border-box">${image}</td>` : ""}<td valign="top" style="vertical-align:top;overflow-wrap:anywhere;word-break:break-word"><h3 class="item-title" style="margin:0 0 4px;font-size:18px;line-height:1.3;color:#211a26">${escapeEmailHtml(itemName)}</h3>${selectionLines.length ? `<p class="item-options" style="margin:0 0 2px;font-size:14px;line-height:1.35;color:#706774">${escapeEmailHtml(selectionLines.join(" · "))}</p>` : ""}${responsive(`<p style="margin:0;font-size:14px;line-height:1.35;color:#706774">${escapeEmailHtml(`Quantity: ${itemQuantity} · Unit price: ${unitPrice}`)}</p><p style="margin:6px 0 0;font-size:16px;line-height:1.35;font-weight:700;color:#211a26">${escapeEmailHtml(`Line total: ${lineTotal}`)}</p>`, `<p style="margin:0;font-size:13px;line-height:1.3;color:#706774">${escapeEmailHtml(`Qty ${itemQuantity} · ${unitPrice}`)}</p><p style="margin:2px 0 0;font-size:13px;line-height:1.3;font-weight:700">${escapeEmailHtml(`Total: ${lineTotal}`)}</p>`)}${componentRows.length ? `<div class="desktop-only" style="margin-top:7px;padding-top:6px;border-top:1px solid #eee8ed">${componentRows.map(([componentName, componentDetails], index) => `<p style="margin:${index ? "6px" : "0"} 0 1px;font-size:14px;line-height:1.35;color:#706774">${escapeEmailHtml(componentName)}</p><p style="margin:0;font-size:14px;line-height:1.35;color:#706774">${escapeEmailHtml(componentDetails)}</p>`).join("")}</div>` : ""}</td></tr></table>${mobileComponents.length ? mobileOnly(`<p style="margin:6px 0 2px;font-size:13px;line-height:1.3;color:#706774">Includes:</p>${mobileComponents.map((line) => `<p style="margin:0 0 3px;font-size:13px;line-height:1.3;color:#706774;overflow-wrap:anywhere;word-break:break-word">${escapeEmailHtml(line)}</p>`).join("")}`) : ""}</td></tr></table>`
    );
  }
  const totalRows = [
    ["Subtotal", money(payload.subtotalCents)],
    ["Delivery fee", money(payload.deliveryFeeCents)],
    ["Total", money(payload.totalCents)],
  ];
  const totals = totalRows.map(([label, amount]) => `${label}: ${amount}`);
  section(
    "Order totals",
    totals,
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse">${totalRows.map(([label, amount], index) => `<tr><td class="total-cell" width="50%" style="width:50%;padding:6px 0;${index === 2 ? "border-top:1px solid #ded6df;font-size:22px;font-weight:700;color:#713a66" : "font-size:16px;color:#706774"}">${label}:</td><td class="total-cell" width="50%" align="right" style="width:50%;padding:6px 0;white-space:nowrap;${index === 2 ? "border-top:1px solid #ded6df;font-size:22px;font-weight:700;color:#713a66" : "font-size:16px"}">${escapeEmailHtml(amount)}</td></tr>`).join("")}</table><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse;margin-top:8px"><tr><td style="padding:2px 0;font-size:14px;color:#706774">Payment method</td><td align="right" style="padding:2px 0;font-size:14px">${escapeEmailHtml(paymentMethodLabel)}</td></tr><tr><td style="padding:2px 0;font-size:14px;color:#706774">Status at placement</td><td align="right" style="padding:2px 0;font-size:14px">${escapeEmailHtml(statusLabel)}</td></tr></table>`
  );
  const delivery = [
    `Recipient: ${required(payload.delivery, "recipientName")}`,
    `Address: ${required(payload.delivery, "address")}`,
    `Area: ${required(payload.delivery, "area")}`,
    `Delivery zone: ${required(payload.delivery, "areaLabel")}`,
    `Phone: ${required(payload.delivery, "phone")}`,
  ];
  // Only remove complete, matching comma-delimited address parts (not substrings).
  const addressParts = required(payload.delivery, "address")
    .split(",")
    .map((part) => part.trim());
  for (const value of [
    required(payload.delivery, "area"),
    required(payload.delivery, "areaLabel"),
  ]) {
    const parts = value.split(",").map((part) => part.trim());
    const present = addressParts.some((_, index) =>
      parts.every(
        (part, offset) =>
          addressParts[index + offset]?.toLowerCase() === part.toLowerCase()
      )
    );
    if (!present) addressParts.push(...parts);
  }
  section(
    "Delivery details",
    delivery,
    responsive(
      [
        required(payload.delivery, "recipientName"),
        required(payload.delivery, "address"),
        [
          ...new Set([
            required(payload.delivery, "area"),
            required(payload.delivery, "areaLabel"),
          ]),
        ].join(" · "),
        `Phone: ${required(payload.delivery, "phone")}`,
      ]
        .map(
          (line) =>
            `<p style="margin:0 0 3px;font-size:15px;line-height:1.4;overflow-wrap:anywhere;word-break:break-word">${escapeEmailHtml(line)}</p>`
        )
        .join(""),
      [
        required(payload.delivery, "recipientName"),
        addressParts.join(", "),
        `Phone: ${required(payload.delivery, "phone")}`,
      ]
        .map(
          (line) =>
            `<p style="margin:0 0 2px;font-size:14px;line-height:1.3;overflow-wrap:anywhere;word-break:break-word">${escapeEmailHtml(line)}</p>`
        )
        .join("")
    )
  );
  const instruction =
    "Use your order reference above and your checkout phone number to track your order.";
  text.push(
    "Track your order",
    trackingUrl.href,
    instruction,
    "",
    "Cosmic Beauty"
  );
  html.push(
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse"><tr><td class="tracking-cell" style="padding:14px 0 0"><h2 class="section-heading" style="margin:0 0 6px;font-size:22px;line-height:1.3">Follow your order</h2>${responsive(paragraph(instruction), `<p style="margin:0;font-size:14px;line-height:1.3">${escapeEmailHtml("Use the reference above and your checkout phone number to track your order.")}</p>`)}<table class="tracking-button" role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:11px 0 0;border-collapse:collapse"><tr><td bgcolor="#713a66" style="background:#713a66;border-radius:8px;text-align:center;mso-padding-alt:12px 22px"><a class="tracking-action" href="${escapeEmailHtml(trackingUrl.href)}" style="display:inline-block;padding:12px 22px;min-height:20px;line-height:20px;font-size:17px;font-weight:700;color:#ffffff;text-decoration:none;border:1px solid #713a66;border-radius:8px">Track your order</a></td></tr></table></td></tr></table>`
  );
  return {
    subject: `Cosmic Beauty order ${reference} received`,
    text: text.join("\n"),
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Thank you for your order</title><style>@media only screen and (max-width:480px){.desktop-only,.order-details-heading{display:none!important}.mobile-only{display:block!important;max-height:none!important;overflow:visible!important}.email-heading{font-size:26px!important;margin-bottom:6px!important}.email-paragraph{font-size:14px!important;line-height:1.35!important;margin-bottom:3px!important}.product-thumbnail{width:48px!important;height:48px!important}.thumbnail-cell{width:56px!important;padding-right:8px!important}.item-title{font-size:15px!important;margin-bottom:2px!important}.item-options{font-size:13px!important;line-height:1.3!important}.item-cell{padding:7px 0!important}.section-cell{padding:9px 0!important}.section-heading{font-size:17px!important;margin-bottom:5px!important}.items-heading{font-size:17px!important;margin-top:10px!important}.total-cell{padding:3px 0!important}.tracking-cell{padding-top:10px!important}.tracking-button{margin-top:8px!important}.tracking-action{padding:10px 18px!important;font-size:15px!important}.email-footer{padding:5px 22px!important}.email-content{padding:16px 14px!important}.email-outer{padding:8px!important}.email-shell{width:100%!important;max-width:100%!important}}</style></head><body style="margin:0;padding:0;background:#f6f1f5;color:#211a26;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.5"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f6f1f5" style="width:100%;table-layout:fixed;border-collapse:collapse"><tr><td class="email-outer" align="center" style="padding:22px 12px;box-sizing:border-box"><!--[if mso]><table role="presentation" width="640" align="center" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]--><table class="email-shell" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:640px;table-layout:fixed;border:1px solid #ded6df;border-radius:12px;background:#ffffff;border-spacing:0;box-sizing:border-box"><tr><td style="padding:14px 22px;border-bottom:1px solid #e8e0e7;color:#713a66;font-size:20px;font-weight:700">Cosmic Beauty</td></tr><tr><td class="email-content" style="padding:20px 26px 22px;overflow-wrap:anywhere;word-break:break-word;box-sizing:border-box">${html.join("\n")}</td></tr><tr><td class="email-footer" style="padding:9px 22px;border-top:1px solid #e8e0e7;color:#706774;font-size:13px">Cosmic Beauty</td></tr></table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`,
  };
}

export function getEmailTemplateKey(messageType) {
  const templateKey = TEMPLATE_KEYS[messageType];
  if (!templateKey) throw new TypeError("Email message type is invalid");
  return templateKey;
}

function templateContent(messageType, payload) {
  const name = required(payload, "recipientName");
  switch (messageType) {
    case "admin_account_setup": {
      const url = required(payload, "actionUrl");
      return {
        subject: "Set up your Cosmic Beauty Admin password",
        heading: "Set up your password",
        greeting: `Hello ${name},`,
        paragraphs: [
          "Your Cosmic Beauty Admin account is ready.",
          "This secure link expires in one hour and can be used only once.",
        ],
        action: { label: "Set up password", url },
      };
    }
    case "admin_password_reset": {
      const url = required(payload, "actionUrl");
      return {
        subject: "Reset your Cosmic Beauty Admin password",
        heading: "Reset your password",
        greeting: `Hello ${name},`,
        paragraphs: [
          "A password reset was requested for your Cosmic Beauty Admin account.",
          "This secure link expires in one hour and can be used only once. Ignore this email if you did not request it.",
        ],
        action: { label: "Reset password", url },
      };
    }
    case "customer_order_placed":
    case "order_confirmation": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `Cosmic Beauty order ${orderReference} received`,
        heading: "Order received",
        greeting: `Hello ${name},`,
        paragraphs: [
          `We received order ${orderReference}.`,
          required(payload, "summary"),
        ],
      };
    }
    case "customer_order_cancelled": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `Cosmic Beauty order ${orderReference} cancelled`,
        heading: "Order cancelled",
        greeting: `Hello ${name},`,
        paragraphs: [`Order ${orderReference} has been cancelled.`],
      };
    }
    case "customer_refund_completed": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `Refund completed for order ${orderReference}`,
        heading: "Refund completed",
        greeting: `Hello ${name},`,
        paragraphs: [
          `The refund for order ${orderReference} has been completed.`,
          required(payload, "refundSummary"),
        ],
      };
    }
    case "internal_new_order": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `New Cosmic Beauty order ${orderReference}`,
        heading: "New order",
        greeting: `Hello ${name},`,
        paragraphs: [
          `Order ${orderReference} is ready for review.`,
          required(payload, "summary"),
        ],
      };
    }
    default:
      throw new TypeError("Email message type is invalid");
  }
}

export function renderEmailTemplate(
  messageType,
  payload,
  templateKey = getEmailTemplateKey(messageType)
) {
  if (
    messageType === "order_confirmation" &&
    templateKey === "order-confirmation-v3"
  )
    return orderConfirmationV3(payload);
  const content = templateContent(messageType, payload);
  let rendered;
  if (templateKey === V2_TEMPLATE_KEYS[messageType]) {
    rendered = messageV2(content);
  } else if (templateKey === LEGACY_TEMPLATE_KEYS[messageType]) {
    rendered = messageV1(content);
  } else {
    throw new TypeError("Email template key is invalid for message type");
  }
  return { subject: content.subject, ...rendered };
}
