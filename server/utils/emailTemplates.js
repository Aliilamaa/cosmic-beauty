const TEMPLATE_KEYS = Object.freeze({
  admin_account_setup: "admin-account-setup-v1",
  admin_password_reset: "admin-password-reset-v1",
  customer_order_placed: "customer-order-placed-v1",
  customer_order_cancelled: "customer-order-cancelled-v1",
  customer_refund_completed: "customer-refund-completed-v1",
  internal_new_order: "internal-new-order-v1",
});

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

function message({ heading, greeting, paragraphs, action = null }) {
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

export function getEmailTemplateKey(messageType) {
  const templateKey = TEMPLATE_KEYS[messageType];
  if (!templateKey) throw new TypeError("Email message type is invalid");
  return templateKey;
}

export function renderEmailTemplate(messageType, payload) {
  const name = required(payload, "recipientName");
  switch (messageType) {
    case "admin_account_setup": {
      const url = required(payload, "actionUrl");
      return {
        subject: "Set up your Cosmic Beauty Admin password",
        ...message({
          heading: "Set up your password",
          greeting: `Hello ${name},`,
          paragraphs: [
            "Your Cosmic Beauty Admin account is ready.",
            "This secure link expires in one hour and can be used only once.",
          ],
          action: { label: "Set up password", url },
        }),
      };
    }
    case "admin_password_reset": {
      const url = required(payload, "actionUrl");
      return {
        subject: "Reset your Cosmic Beauty Admin password",
        ...message({
          heading: "Reset your password",
          greeting: `Hello ${name},`,
          paragraphs: [
            "A password reset was requested for your Cosmic Beauty Admin account.",
            "This secure link expires in one hour and can be used only once. Ignore this email if you did not request it.",
          ],
          action: { label: "Reset password", url },
        }),
      };
    }
    case "customer_order_placed": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `Cosmic Beauty order ${orderReference} received`,
        ...message({
          heading: "Order received",
          greeting: `Hello ${name},`,
          paragraphs: [
            `We received order ${orderReference}.`,
            required(payload, "summary"),
          ],
        }),
      };
    }
    case "customer_order_cancelled": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `Cosmic Beauty order ${orderReference} cancelled`,
        ...message({
          heading: "Order cancelled",
          greeting: `Hello ${name},`,
          paragraphs: [`Order ${orderReference} has been cancelled.`],
        }),
      };
    }
    case "customer_refund_completed": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `Refund completed for order ${orderReference}`,
        ...message({
          heading: "Refund completed",
          greeting: `Hello ${name},`,
          paragraphs: [
            `The refund for order ${orderReference} has been completed.`,
            required(payload, "refundSummary"),
          ],
        }),
      };
    }
    case "internal_new_order": {
      const orderReference = required(payload, "orderReference");
      return {
        subject: `New Cosmic Beauty order ${orderReference}`,
        ...message({
          heading: "New order",
          greeting: `Hello ${name},`,
          paragraphs: [
            `Order ${orderReference} is ready for review.`,
            required(payload, "summary"),
          ],
        }),
      };
    }
    default:
      throw new TypeError("Email message type is invalid");
  }
}
