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

export function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function usernameValidationError(value) {
  const username = normalizeUsername(value);
  if (!USERNAME_PATTERN.test(username)) {
    return "Username must contain 3 to 32 ASCII letters or numbers and may use single internal dots, underscores, or hyphens";
  }
  if (RESERVED_USERNAMES.has(username)) {
    return "That username is reserved";
  }
  return "";
}
