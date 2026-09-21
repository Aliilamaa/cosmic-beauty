import { apiRequest } from "./api.js";

export const listOrders = (filters = {}, options) => {
  const query = new URLSearchParams(
    Object.entries(filters).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    )
  );
  return apiRequest(`/api/admin/orders?${query}`, options);
};

export const getOrder = (id, options) =>
  apiRequest(`/api/admin/orders/${encodeURIComponent(id)}`, options);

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

/* Warehouse action, not a status change: it moves inventory only, so it never
   touches order.status. See confirmReturnedStock in orderService.js. */
export const confirmReturnedStock = (id, body) =>
  apiRequest(`/api/admin/orders/${encodeURIComponent(id)}/returned-stock`, {
    method: "PATCH",
    body,
  });

/* Its own endpoint rather than a payment-status edit: a refund moves money and
   must write the Transaction that reverses the payment, so it can never be
   expressible as a status change. The body carries expectedVersion alone --
   every amount comes from the payment being reversed, on the server. */
export const refundOrder = (id, body) =>
  apiRequest(`/api/admin/orders/${encodeURIComponent(id)}/refund`, {
    method: "PATCH",
    body,
  });
