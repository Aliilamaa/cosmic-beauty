import { apiRequest, setCsrfToken } from "./api.js";

function acceptSession(response) {
  setCsrfToken(response.csrfToken);
  return response.user;
}

export async function restoreSession() {
  return acceptSession(await apiRequest("/api/admin/auth/session"));
}

export async function login(credentials) {
  return acceptSession(
    await apiRequest("/api/admin/auth/login", {
      method: "POST",
      body: credentials,
    })
  );
}

export async function logout() {
  try {
    await apiRequest("/api/admin/auth/logout", { method: "POST" });
  } finally {
    setCsrfToken(null);
  }
}

export function clearLocalSession() {
  setCsrfToken(null);
}

export function setupPassword(token, password) {
  return apiRequest("/api/admin/auth/setup-password", {
    method: "POST",
    body: { token, password },
  });
}

export function resetPassword(token, password) {
  return apiRequest("/api/admin/auth/reset-password", {
    method: "POST",
    body: { token, password },
  });
}

export function forgotPassword(email) {
  return apiRequest("/api/admin/auth/forgot-password", {
    method: "POST",
    body: { email },
  });
}
