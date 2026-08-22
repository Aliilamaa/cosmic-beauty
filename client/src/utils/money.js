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
