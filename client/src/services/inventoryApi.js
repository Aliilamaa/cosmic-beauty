import { apiRequest } from "./api.js";
export const listInventory = (filters = {}, options) => {
  const normalized =
    typeof filters === "string" ? { search: filters } : filters;
  const query = new URLSearchParams(
    Object.entries(normalized).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    )
  );
  return apiRequest(`/api/admin/inventory?${query}`, options);
};
export const getInventoryHistory = (variantId, cursor = null) => {
  const query = new URLSearchParams();
  if (cursor) query.set("cursor", cursor);
  return apiRequest(`/api/admin/inventory/${variantId}/history?${query}`);
};
export const adjustInventory = (variantId, body) =>
  apiRequest(`/api/admin/inventory/${variantId}/adjustments`, {
    method: "POST",
    body,
  });
export const updateLowStockThreshold = (variantId, body) =>
  apiRequest(`/api/admin/inventory/${variantId}/low-stock-threshold`, {
    method: "PUT",
    body,
  });
