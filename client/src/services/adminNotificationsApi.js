import { apiRequest } from "./api.js";

// One read endpoint returns both the bounded list and the unread count, so the
// bell never needs a second request.
export const listNotifications = (limit = 10, options) =>
  apiRequest(`/api/admin/notifications?limit=${limit}`, options);

export const markNotificationRead = (id) =>
  apiRequest(`/api/admin/notifications/${encodeURIComponent(id)}/read`, {
    method: "PATCH",
  });

export const markAllNotificationsRead = () =>
  apiRequest("/api/admin/notifications/read-all", { method: "POST" });

export const markNotificationUnread = (id) =>
  apiRequest(`/api/admin/notifications/${encodeURIComponent(id)}/unread`, {
    method: "PATCH",
  });

export const dismissNotification = (id) =>
  apiRequest(`/api/admin/notifications/${encodeURIComponent(id)}/dismiss`, {
    method: "POST",
  });
