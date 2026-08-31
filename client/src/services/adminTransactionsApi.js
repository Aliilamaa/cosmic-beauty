import { apiRequest } from "./api.js";

export const listTransactions = (filters = {}) => {
  const query = new URLSearchParams(
    Object.entries(filters).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    )
  );
  return apiRequest(`/api/admin/transactions?${query}`);
};

export const getTransaction = (id) =>
  apiRequest(`/api/admin/transactions/${encodeURIComponent(id)}`);
