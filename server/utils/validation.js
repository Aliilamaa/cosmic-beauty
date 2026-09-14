import { AppError } from "./appError.js";
import { ADMIN_ROLES } from "./adminPermissions.js";

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_PATTERN = /^\+[1-9]\d{7,14}$/;
const USERNAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9]|[._-](?=[a-z0-9])){1,30}[a-z0-9]$/;
const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "root",
  "system",
  "staff",
  "support",
  "security",
  "owner",
  "api",
  "www",
  "cosmicbeauty",
  "cosmic.beauty",
  "cosmic_beauty",
  "cosmic-beauty",
]);

// Header-injection guard: control characters and DEL. Kept as a codepoint scan
// rather than a regex so the range needs no control characters in source.
export function containsHeaderControl(value) {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0);
    return code <= 31 || code === 127;
  });
}

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/* One address-safety rule, shared by configuration and by the staging
   recipient guard so the two cannot drift apart.

   The control-character test runs on the RAW value on purpose: trim() strips
   \t \n \v \f and \r, so checking after normalisation would erase exactly the
   evidence of a header-injection attempt and let "\nqa@example.test" pass as
   "qa@example.test". Benign surrounding spaces still normalise away, which
   matches the existing behaviour everywhere else in the system.

   Returns the normalised address, or null when the value is unusable. */
export function safeEmailAddress(value) {
  if (typeof value !== "string" || containsHeaderControl(value)) {
    return null;
  }
  const email = normalizeEmail(value);
  if (email.length === 0 || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return null;
  }
  return email;
}

export function validateEmail(value, fieldName = "Email") {
  const email = normalizeEmail(value);
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new AppError(422, `${fieldName} is invalid`, "VALIDATION_ERROR");
  }
  return email;
}

export function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function validateUsername(value) {
  const username = normalizeUsername(value);
  if (!USERNAME_PATTERN.test(username)) {
    throw new AppError(
      422,
      "Username must contain 3 to 32 ASCII letters or numbers and may use single internal dots, underscores, or hyphens",
      "VALIDATION_ERROR"
    );
  }
  if (RESERVED_USERNAMES.has(username)) {
    throw new AppError(422, "That username is reserved", "VALIDATION_ERROR");
  }
  return username;
}

export function validateName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 2 || name.length > 120) {
    throw new AppError(
      422,
      "Name must contain between 2 and 120 characters",
      "VALIDATION_ERROR"
    );
  }
  return name;
}

export function validateRole(value) {
  if (![ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF].includes(value)) {
    throw new AppError(422, "Role must be admin or staff", "VALIDATION_ERROR");
  }
  return value;
}

export function getPasswordMetrics(password) {
  if (typeof password !== "string") {
    return { graphemeCount: 0, byteLength: 0 };
  }
  return {
    graphemeCount: Array.from(graphemeSegmenter.segment(password)).length,
    byteLength: Buffer.byteLength(password, "utf8"),
  };
}

export function validatePassword(password) {
  const { graphemeCount, byteLength } = getPasswordMetrics(password);
  if (graphemeCount < 12) {
    throw new AppError(
      422,
      "Password must contain at least 12 characters",
      "PASSWORD_POLICY_ERROR"
    );
  }
  if (byteLength > 72) {
    throw new AppError(
      422,
      "Password must not exceed 72 UTF-8 bytes",
      "PASSWORD_POLICY_ERROR"
    );
  }
  return password;
}

function validateInstagramUrl(value) {
  if (value === null || value === undefined || value.trim() === "") {
    return null;
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new AppError(422, "Instagram URL is invalid", "VALIDATION_ERROR");
  }
  const hostname = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    (hostname !== "instagram.com" && !hostname.endsWith(".instagram.com"))
  ) {
    throw new AppError(
      422,
      "Instagram URL must use HTTPS on instagram.com",
      "VALIDATION_ERROR"
    );
  }
  return url.toString();
}

export function validateStoreDetails(input) {
  const businessPhone =
    typeof input.businessPhone === "string" ? input.businessPhone.trim() : "";
  if (!E164_PATTERN.test(businessPhone)) {
    throw new AppError(
      422,
      "Business phone must use E.164 format",
      "VALIDATION_ERROR"
    );
  }
  for (const key of [
    "beirutDeliveryFeeCents",
    "outsideBeirutDeliveryFeeCents",
  ]) {
    if (!Number.isSafeInteger(input[key]) || input[key] < 0) {
      throw new AppError(
        422,
        "Delivery fees must be non-negative integer cents",
        "VALIDATION_ERROR"
      );
    }
  }
  return {
    supportEmail: validateEmail(input.supportEmail, "Support email"),
    businessPhone,
    instagramUrl: validateInstagramUrl(input.instagramUrl),
    orderNotificationEmail: validateEmail(
      input.orderNotificationEmail,
      "Order notification email"
    ),
    beirutDeliveryFeeCents: input.beirutDeliveryFeeCents,
    outsideBeirutDeliveryFeeCents: input.outsideBeirutDeliveryFeeCents,
  };
}
