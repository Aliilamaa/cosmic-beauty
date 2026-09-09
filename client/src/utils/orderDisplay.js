// Friendly display only -- never the identifier. `value` is the server's
// zero-padded order number (e.g. "001", "1000"); this only adds the "#".
export function formatDisplayOrderNumber(value) {
  return value ? `#${value}` : "";
}
