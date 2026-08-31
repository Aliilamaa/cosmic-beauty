import { apiRequest } from "./api.js";

export const listOrders = (filters = {}) => {
  const query = new URLSearchParams(
    Object.entries(filters).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    )
  );
  return apiRequest(`/api/admin/orders?${query}`);
};

export const getOrder = (id) =>
  apiRequest(`/api/admin/orders/${encodeURIComponent(id)}`);

export const updateOrderStatus = (id, body) =>
  apiRequest(`/api/admin/orders/${encodeURIComponent(id)}/status`, {
    method: "PATCH",
    body,
  });

export const updateOrderPayment = (id, body) =>
  apiRequest(`/api/admin/orders/${encodeURIComponent(id)}/payment`, {
    method: "PATCH",
    body,
  });
