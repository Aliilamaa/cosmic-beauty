import { AppError } from "./appError.js";

export const CONTENT_POLICY_SLUGS = Object.freeze([
  "delivery",
  "cancellation-refund",
  "privacy",
  "terms",
]);
export const CONTENT_CTA_PATHS = Object.freeze([
  "/",
  "/shop",
  "/about",
  "/track-order",
]);

const POLICY_SLUG_SET = new Set(CONTENT_POLICY_SLUGS);
const CTA_PATH_SET = new Set(CONTENT_CTA_PATHS);
function containsUnsafeControl(value) {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0);
    return (code < 32 && code !== 9 && code !== 10) || code === 127;
  });
}

function invalid(message, details) {
  const error = new AppError(422, message, "INVALID_CONTENT");
  if (details) error.details = details;
  throw error;
}

function objectWithOnly(input, allowed) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    invalid("Website Content must be an object");
  }
  const unknownFields = Object.keys(input).filter((key) => !allowed.has(key));
  if (unknownFields.length)
    invalid("Unsupported Website Content fields", { unknownFields });
}

function text(value, name, maximum, { required = true } = {}) {
  if (value === null && !required) return null;
  if (typeof value !== "string") invalid(`${name} must be plain text`);
  const normalized = value.replace(/\r\n?/gu, "\n").trim();
  if (containsUnsafeControl(normalized))
    invalid(`${name} contains unsafe control characters`);
  if (required && normalized.length === 0) invalid(`${name} is required`);
  if (!required && normalized.length === 0) return null;
  if (normalized.length > maximum)
    invalid(`${name} must be ${maximum} characters or fewer`);
  return normalized;
}

export function expectedVersion(value) {
  if (!Number.isInteger(value) || value < 0)
    invalid("expectedVersion must be a non-negative integer");
  return value;
}

export function validateHomepage(input) {
  objectWithOnly(
    input,
    new Set([
      "kicker",
      "heading",
      "supportingText",
      "ctaLabel",
      "ctaPath",
      "expectedVersion",
    ])
  );
  const ctaPath = text(input.ctaPath, "CTA destination", 20);
  if (!CTA_PATH_SET.has(ctaPath)) invalid("CTA destination is not allowed");
  return {
    kicker: text(input.kicker, "Kicker", 120, { required: false }),
    heading: text(input.heading, "Heading", 120),
    supportingText: text(input.supportingText, "Supporting text", 300, {
      required: false,
    }),
    ctaLabel: text(input.ctaLabel, "CTA label", 40),
    ctaPath,
    expectedVersion: expectedVersion(input.expectedVersion),
  };
}

export function validateAbout(input) {
  objectWithOnly(input, new Set(["heading", "body", "expectedVersion"]));
  return {
    heading: text(input.heading, "Heading", 120),
    body: text(input.body, "Body", 8000),
    expectedVersion: expectedVersion(input.expectedVersion),
  };
}

export function validatePolicySlug(slug) {
  if (typeof slug !== "string" || !POLICY_SLUG_SET.has(slug)) {
    throw new AppError(404, "Policy not found", "CONTENT_POLICY_NOT_FOUND");
  }
  return slug;
}

export function validatePolicy(input) {
  objectWithOnly(input, new Set(["title", "body", "expectedVersion"]));
  return {
    title: text(input.title, "Title", 120),
    body: text(input.body, "Body", 40000),
    expectedVersion: expectedVersion(input.expectedVersion),
  };
}

export function validateImageFields(input) {
  objectWithOnly(input, new Set(["altText", "expectedVersion"]));
  return {
    altText:
      text(input.altText ?? "", "Alt text", 300, { required: false }) ?? "",
    expectedVersion: expectedVersion(
      typeof input.expectedVersion === "string" &&
        /^\d+$/u.test(input.expectedVersion)
        ? Number(input.expectedVersion)
        : input.expectedVersion
    ),
  };
}

export function validateImageDelete(input) {
  objectWithOnly(input, new Set(["expectedVersion"]));
  return { expectedVersion: expectedVersion(input.expectedVersion) };
}
