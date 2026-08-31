import { apiRequest } from "./api.js";

export const getHomepage = () => apiRequest("/api/admin/content/homepage");
export const saveHomepage = (body) =>
  apiRequest("/api/admin/content/homepage", { method: "PUT", body });
export const getAbout = () => apiRequest("/api/admin/content/about");
export const saveAbout = (body) =>
  apiRequest("/api/admin/content/about", { method: "PUT", body });
export const getPolicies = () => apiRequest("/api/admin/content/policies");
export const getPolicy = (slug) =>
  apiRequest(`/api/admin/content/policies/${encodeURIComponent(slug)}`);
export const getPolicyVersion = (slug, version) =>
  apiRequest(
    `/api/admin/content/policies/${encodeURIComponent(slug)}/versions/${version}`
  );
export const publishPolicy = (slug, body) =>
  apiRequest(
    `/api/admin/content/policies/${encodeURIComponent(slug)}/versions`,
    {
      method: "POST",
      body,
    }
  );

export function uploadContentImage(target, { file, altText, expectedVersion }) {
  const body = new FormData();
  body.set("image", file);
  body.set("altText", altText);
  body.set("expectedVersion", String(expectedVersion));
  return apiRequest(`/api/admin/content/${target}/image`, {
    method: "POST",
    body,
  });
}

export const removeContentImage = (target, expectedVersion) =>
  apiRequest(`/api/admin/content/${target}/image`, {
    method: "DELETE",
    body: { expectedVersion },
  });
