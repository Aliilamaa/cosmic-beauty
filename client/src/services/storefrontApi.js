import { apiRequest } from "./api.js";

export const getLanding = () => apiRequest("/api/storefront/landing");

export const getProducts = (filters = {}) => {
  const query = new URLSearchParams(
    Object.entries(filters).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    )
  );
  return apiRequest(`/api/storefront/products?${query}`);
};

export const getProduct = (slug) =>
  apiRequest(`/api/storefront/products/${encodeURIComponent(slug)}`);

export const validateCart = (items) =>
  apiRequest("/api/storefront/cart/validate", {
    method: "POST",
    body: { items },
  });

export const validateCheckout = (body) =>
  apiRequest("/api/storefront/checkout/validate", { method: "POST", body });

export const placeOrder = (body, idempotencyKey) =>
  apiRequest("/api/storefront/orders", {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey },
    body,
  });

export const trackOrder = (body) =>
  apiRequest("/api/storefront/track-order", { method: "POST", body });

export const storefrontImageUrl = (imageId, rendition, version) =>
  `${import.meta.env.VITE_API_URL}/api/storefront/images/${imageId}/${rendition}${Number.isInteger(version) ? `?v=${version}` : ""}`;
