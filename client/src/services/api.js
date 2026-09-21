const API_URL = import.meta.env.VITE_API_URL;
export const PASSIVE_REQUEST = { headers: { "X-Session-Activity": "passive" } };

let csrfToken = null;

export class ApiError extends Error {
  constructor(status, message, details = null, code = null) {
    super(message);
    this.status = status;
    this.details = details;
    this.code = code;
  }
}

export function setCsrfToken(token) {
  csrfToken = token || null;
}

export function isVersionConflict(error) {
  return (
    error?.status === 409 &&
    (error.code === "VERSION_CONFLICT" ||
      error.code === "PRODUCT_IMAGE_CONFLICT" ||
      error.code === "CONTENT_CONFLICT" ||
      String(error.code || "").endsWith("_VERSION_CONFLICT"))
  );
}

export async function apiRequest(path, options = {}) {
  const method = options.method || "GET";
  const headers = new Headers(options.headers);
  const hasBody = options.body !== undefined;
  const isFormData = options.body instanceof FormData;
  if (hasBody && !isFormData) headers.set("Content-Type", "application/json");
  if (!["GET", "HEAD", "OPTIONS"].includes(method) && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    method,
    headers,
    body: hasBody
      ? isFormData
        ? options.body
        : JSON.stringify(options.body)
      : undefined,
    credentials: "include",
  });
  if (response.status === 401) {
    csrfToken = null;
    window.dispatchEvent(new Event("admin:unauthorized"));
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(
      response.status,
      body.message || "Request failed",
      body.details || body.errors || null,
      body.code || null
    );
  }
  return response.status === 204 ? null : response.json();
}

export default API_URL;
