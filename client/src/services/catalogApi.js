import { apiRequest } from "./api.js";
export const listCategories = () => apiRequest("/api/admin/catalog/categories");
export const createCategory = (body) =>
  apiRequest("/api/admin/catalog/categories", { method: "POST", body });
export const updateCategory = (id, body) =>
  apiRequest(`/api/admin/catalog/categories/${id}`, { method: "PUT", body });
export const reorderCategories = (parentId, categories) =>
  apiRequest("/api/admin/catalog/categories/order", {
    method: "PUT",
    body: { parentId, categories },
  });
export const setCategoryActive = (id, active, version) =>
  apiRequest(
    `/api/admin/catalog/categories/${id}/${active ? "reactivate" : "archive"}`,
    { method: "POST", body: { version } }
  );
export const deleteCategory = (id, version) =>
  apiRequest(`/api/admin/catalog/categories/${id}`, {
    method: "DELETE",
    body: { version },
  });
export function uploadCategoryImage(id, file, expectedVersion) {
  const body = new FormData();
  body.append("image", file);
  body.append("expectedVersion", String(expectedVersion));
  return apiRequest(`/api/admin/catalog/categories/${id}/image`, {
    method: "POST",
    body,
  });
}
export const removeCategoryImage = (id, expectedVersion) =>
  apiRequest(`/api/admin/catalog/categories/${id}/image`, {
    method: "DELETE",
    body: { expectedVersion },
  });
export const adminCategoryImageUrl = (imageId, rendition = "thumbnail") =>
  `${import.meta.env.VITE_API_URL}/api/admin/catalog/categories/images/${imageId}/${rendition}`;
export const listBrands = () => apiRequest("/api/admin/catalog/brands");
export const createBrand = (body) =>
  apiRequest("/api/admin/catalog/brands", { method: "POST", body });
export const updateBrand = (id, body) =>
  apiRequest(`/api/admin/catalog/brands/${id}`, { method: "PUT", body });
export const setBrandActive = (id, active, version) =>
  apiRequest(
    `/api/admin/catalog/brands/${id}/${active ? "reactivate" : "archive"}`,
    { method: "POST", body: { version } }
  );
export const deleteBrand = (id, version) =>
  apiRequest(`/api/admin/catalog/brands/${id}`, {
    method: "DELETE",
    body: { version },
  });
/* Brand logo. Multipart, so expectedVersion travels as a string -- there is
   no JSON coercion on this path and the server narrows a digits-only string
   back to a number. Both endpoints return the full hydrated brand, and both
   bump its version. */
export function uploadBrandLogo(id, { file, altText = "", expectedVersion }) {
  const body = new FormData();
  body.append("image", file);
  body.append("altText", altText);
  body.append("expectedVersion", String(expectedVersion));
  return apiRequest(`/api/admin/catalog/brands/${id}/logo`, {
    method: "POST",
    body,
  });
}
export const removeBrandLogo = (id, expectedVersion) =>
  apiRequest(`/api/admin/catalog/brands/${id}/logo`, {
    method: "DELETE",
    body: { expectedVersion },
  });
export const listProducts = (filters = {}, options) => {
  const query = new URLSearchParams(
    Object.entries(filters).filter(
      ([, value]) => value !== "" && value !== null && value !== undefined
    )
  );
  return apiRequest(`/api/admin/catalog/products?${query}`, options);
};
export const getProduct = (id) =>
  apiRequest(`/api/admin/catalog/products/${id}`);
export const getProductActivationIssues = (id) =>
  apiRequest(`/api/admin/catalog/products/${id}/activation-issues`);
export const createProduct = (body) =>
  apiRequest("/api/admin/catalog/products", { method: "POST", body });
export const updateProduct = (id, body) =>
  apiRequest(`/api/admin/catalog/products/${id}`, { method: "PUT", body });
export const deleteProduct = (id, version) =>
  apiRequest(`/api/admin/catalog/products/${id}`, {
    method: "DELETE",
    body: { version },
  });
export const deleteProductVariant = (productId, variantId, body) =>
  apiRequest(`/api/admin/catalog/products/${productId}/variants/${variantId}`, {
    method: "DELETE",
    body,
  });
export const updateProductVariant = (productId, variantId, body) =>
  apiRequest(`/api/admin/catalog/products/${productId}/variants/${variantId}`, {
    method: "PUT",
    body,
  });
export const removeAllProductVariants = (productId, body) =>
  apiRequest(`/api/admin/catalog/products/${productId}/variants/remove-all`, {
    method: "POST",
    body,
  });
export const convertProductSellableMode = (productId, body) =>
  apiRequest(`/api/admin/catalog/products/${productId}/sellable-mode`, {
    method: "POST",
    body,
  });
export const updateProductVariantSku = (productId, variantId, body) =>
  apiRequest(
    `/api/admin/catalog/products/${productId}/variants/${variantId}/sku`,
    { method: "PATCH", body }
  );
export const deleteProductOptionType = (productId, optionTypeId, version) =>
  apiRequest(
    `/api/admin/catalog/products/${productId}/option-types/${optionTypeId}`,
    { method: "DELETE", body: { version } }
  );
export const deleteProductOptionValue = (
  productId,
  optionTypeId,
  optionValueId,
  version
) =>
  apiRequest(
    `/api/admin/catalog/products/${productId}/option-types/${optionTypeId}/values/${optionValueId}`,
    { method: "DELETE", body: { version } }
  );
export const saveQuickFacts = (id, body) =>
  apiRequest(`/api/admin/catalog/products/${id}/quick-facts`, {
    method: "PUT",
    body,
  });
export const saveConfiguration = (id, body) =>
  apiRequest(`/api/admin/catalog/products/${id}/configuration`, {
    method: "PUT",
    body,
  });
export const saveCompleteLook = (id, body) =>
  apiRequest(`/api/admin/catalog/products/${id}/complete-look`, {
    method: "PUT",
    body,
  });
export const searchSetComponentSkus = (id, search) =>
  apiRequest(
    `/api/admin/catalog/products/${id}/set-components/search?${new URLSearchParams({ search })}`
  );
export const saveSetConfiguration = (id, body) =>
  apiRequest(`/api/admin/catalog/products/${id}/set-configuration`, {
    method: "PUT",
    body,
  });
export const transitionProduct = (id, action, version, edits = undefined) =>
  apiRequest(`/api/admin/catalog/products/${id}/${action}`, {
    method: "POST",
    body: { version, ...(edits === undefined ? {} : { edits }) },
  });
export function uploadProductImage(id, { file, altText, expectedVersion }) {
  const body = new FormData();
  body.append("image", file);
  body.append("altText", altText);
  body.append("expectedVersion", String(expectedVersion));
  return apiRequest(`/api/admin/catalog/products/${id}/images`, {
    method: "POST",
    body,
  });
}
export function replaceProductImage(
  id,
  imageId,
  { file, altText, expectedVersion }
) {
  const body = new FormData();
  if (file) body.append("image", file);
  if (altText !== undefined) body.append("altText", altText);
  body.append("expectedVersion", String(expectedVersion));
  return apiRequest(`/api/admin/catalog/products/${id}/images/${imageId}`, {
    method: "PUT",
    body,
  });
}
export const reorderProductImages = (id, imageIds, expectedVersion) =>
  apiRequest(`/api/admin/catalog/products/${id}/images/order`, {
    method: "PUT",
    body: { imageIds, expectedVersion },
  });
export const archiveProductImage = (id, imageId, expectedVersion) =>
  apiRequest(`/api/admin/catalog/products/${id}/images/${imageId}`, {
    method: "DELETE",
    body: { expectedVersion },
  });
export const restoreProductImage = (id, imageId, expectedVersion) =>
  apiRequest(`/api/admin/catalog/products/${id}/images/${imageId}/restore`, {
    method: "POST",
    body: { expectedVersion },
  });
/* Admin preview for a persisted Brand logo.
   Distinct from brandLogoImageUrl in storefrontApi.js, which is the public
   route and deliberately serves ACTIVE brands only: an archived Brand keeps
   its uploaded logo, and the Admin has to keep showing it. */
export const adminBrandLogoImageUrl = (imageId, rendition = "thumbnail") =>
  `${import.meta.env.VITE_API_URL}/api/admin/catalog/brands/images/${imageId}/${rendition}`;
export const productImageUrl = (imageId, rendition = "thumbnail", version) =>
  `${import.meta.env.VITE_API_URL}/api/admin/catalog/images/${imageId}/${rendition}${Number.isInteger(version) ? `?v=${version}` : ""}`;
