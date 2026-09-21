import { apiRequest } from "./api.js";

export const listTransactions = (filters = {}, options) => {
  const query = new URLSearchParams(
    Object.entries(filters).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    )
  );
  return apiRequest(`/api/admin/transactions?${query}`, options);
};

export const getTransaction = (id) =>
  apiRequest(`/api/admin/transactions/${encodeURIComponent(id)}`);
