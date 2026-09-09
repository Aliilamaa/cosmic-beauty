export function displayOrderNumber(value) {
  const normalized = String(value ?? "");
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new TypeError("Order number is invalid");
  }
  return normalized.padStart(3, "0");
}
