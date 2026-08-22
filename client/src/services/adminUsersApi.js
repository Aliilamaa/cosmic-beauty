import { apiRequest } from "./api.js";

export const getUsers = () => apiRequest("/api/admin/users");
export const createUser = (body) =>
  apiRequest("/api/admin/users", { method: "POST", body });
export const changeUserRole = (id, role) =>
  apiRequest(`/api/admin/users/${id}/role`, {
    method: "PATCH",
    body: { role },
  });
export const deactivateUser = (id) =>
  apiRequest(`/api/admin/users/${id}/deactivate`, { method: "POST" });
export const reactivateUser = (id) =>
  apiRequest(`/api/admin/users/${id}/reactivate`, { method: "POST" });
export const generateSetupLink = (id) =>
  apiRequest(`/api/admin/users/${id}/setup-link`, { method: "POST" });
export const generateResetLink = (id) =>
  apiRequest(`/api/admin/users/${id}/reset-link`, { method: "POST" });
