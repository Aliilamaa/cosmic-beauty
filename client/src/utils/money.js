export function dollarsToCents(value) {
  const normalized = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    throw new Error(
      "Enter a non-negative USD amount with at most two decimals"
    );
  }
  const [dollars, cents = ""] = normalized.split(".");
  const result = BigInt(dollars) * 100n + BigInt(cents.padEnd(2, "0"));
  if (result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("USD amount is too large");
  return Number(result);
}

export function centsToDollars(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) return "";
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

const CENTS_PATTERN = /^-?\d+$/;

/**
 * Formats exact decimal-string cents, as the bigint money columns are returned
 * by the API. Deliberately separate from centsToDollars: this one never touches
 * Number or parseFloat, so it stays exact above Number.MAX_SAFE_INTEGER where
 * the number-based helper silently gives up. A leading minus is accepted so a
 * future reversal-aware total can render without a second formatter; nothing
 * here creates or implies refund behaviour.
 */
export function centsStringToDollars(value, { group = false } = {}) {
  const raw =
    typeof value === "bigint" ? value.toString() : String(value ?? "").trim();
  if (!CENTS_PATTERN.test(raw)) return "";
  const negative = raw.startsWith("-");
  const digits = (negative ? raw.slice(1) : raw).padStart(3, "0");
  const dollars = digits.slice(0, -2).replace(/^0+(?=\d)/, "");
  // Grouping is a regex over the digit string, so it stays exact at any
  // magnitude. Off by default, which keeps every existing caller's output
  // byte-for-byte identical.
  const whole = group ? dollars.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : dollars;
  return `${negative ? "-" : ""}${whole}.${digits.slice(-2)}`;
}
