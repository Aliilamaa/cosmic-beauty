const API_URL = import.meta.env.VITE_API_URL;

let csrfToken = null;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function setCsrfToken(token) {
  csrfToken = token || null;
}

export async function apiRequest(path, options = {}) {
  const method = options.method || "GET";
  const headers = new Headers(options.headers);
  const hasBody = options.body !== undefined;
  if (hasBody) headers.set("Content-Type", "application/json");
  if (!["GET", "HEAD", "OPTIONS"].includes(method) && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    method,
    headers,
    body: hasBody ? JSON.stringify(options.body) : undefined,
    credentials: "include",
  });
  if (response.status === 401) {
    csrfToken = null;
    window.dispatchEvent(new Event("admin:unauthorized"));
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.message || "Request failed");
  }
  return response.status === 204 ? null : response.json();
}

export default API_URL;
