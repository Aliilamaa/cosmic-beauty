const TEMPLATE_KEYS = Object.freeze({
  admin_account_setup: "admin-account-setup-v2",
  admin_password_reset: "admin-password-reset-v2",
  customer_order_placed: "customer-order-placed-v2",
  order_confirmation: "order-confirmation-v2",
  customer_order_cancelled: "customer-order-cancelled-v2",
  customer_refund_completed: "customer-refund-completed-v2",
  internal_new_order: "internal-new-order-v2",
});

const LEGACY_TEMPLATE_KEYS = Object.freeze(
  Object.fromEntries(
    Object.entries(TEMPLATE_KEYS).map(([messageType, templateKey]) => [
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
  const content = templateContent(messageType, payload);
  let rendered;
  if (templateKey === TEMPLATE_KEYS[messageType]) {
    rendered = messageV2(content);
  } else if (templateKey === LEGACY_TEMPLATE_KEYS[messageType]) {
    rendered = messageV1(content);
  } else {
    throw new TypeError("Email template key is invalid for message type");
  }
  return { subject: content.subject, ...rendered };
}
