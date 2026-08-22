import { apiRequest } from "./api.js";

export const getStoreDetails = () => apiRequest("/api/admin/store-details");
export const saveStoreDetails = (body) =>
  apiRequest("/api/admin/store-details", { method: "PUT", body });
