export class EmailProviderError extends Error {
  constructor({ category, code, retryable }) {
    super("Transactional email provider request failed");
    this.name = "EmailProviderError";
    this.category = category;
    this.code = code || null;
    this.retryable = retryable;
  }
}

export function assertEmailProviderAdapter(adapter) {
  if (
    !adapter ||
    typeof adapter.send !== "function" ||
    typeof adapter.verifyWebhook !== "function"
  ) {
    throw new TypeError("A valid email provider adapter is required");
  }
  return adapter;
}
