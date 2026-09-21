import { apiRequest } from "./api.js";

export const getMonthlyRevenue = ({ month, page, limit } = {}, options) => {
  const query = new URLSearchParams();
  // month is omitted entirely on the initial load so the server picks the
  // authoritative current Asia/Beirut month. The browser never sends a period
  // boundary, an offset or a timezone.
  if (month) query.set("month", month);
  if (page) query.set("page", String(page));
  if (limit) query.set("limit", String(limit));
  const search = query.toString();
  return apiRequest(`/api/admin/revenue${search ? `?${search}` : ""}`, options);
};
