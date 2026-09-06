import { apiRequest } from "./api.js";

export const getUsers = () => apiRequest("/api/admin/users");
export const createUser = (body) =>
  apiRequest("/api/admin/users", { method: "POST", body });
export const changeUsername = (id, username, currentUsername) =>
  apiRequest(`/api/admin/users/${id}/username`, {
    method: "PATCH",
    body: { username, currentUsername },
  });
export const changeUserRole = (id, role) =>
  apiRequest(`/api/admin/users/${id}/role`, {
    method: "PATCH",
    body: { role },
  });
export const changeUserName = (id, name) =>
  apiRequest(`/api/admin/users/${id}/name`, {
    method: "PATCH",
    body: { name },
  });
export const changeUserEmail = (id, email, currentPassword) =>
  apiRequest(`/api/admin/users/${id}/email`, {
    method: "PATCH",
    body: { email, currentPassword },
  });
export const deactivateUser = (id) =>
  apiRequest(`/api/admin/users/${id}/deactivate`, { method: "POST" });
export const reactivateUser = (id) =>
  apiRequest(`/api/admin/users/${id}/reactivate`, { method: "POST" });
export const setStaffPassword = (id, body) =>
  apiRequest(`/api/admin/users/${id}/password`, { method: "PATCH", body });
export const sendResetEmail = (id) =>
  apiRequest(`/api/admin/users/${id}/reset-email`, { method: "POST" });
