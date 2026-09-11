import { json, Router } from "express";
import { createCatalogCategoryController } from "../controllers/catalogCategoryController.js";
import { createCatalogBrandController } from "../controllers/catalogBrandController.js";
import { createCatalogProductController } from "../controllers/catalogProductController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { requireJson } from "../middleware/validateRequest.js";
import { productImageUpload } from "../middleware/productImageUpload.js";
import { brandLogoUpload } from "../middleware/brandLogoUpload.js";
import { categoryImageUpload } from "../middleware/categoryImageUpload.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

const STANDARD_JSON_LIMIT = "100kb";
const LARGE_CATALOG_JSON_LIMIT = "1mb";

export function createCatalogRoutes({
  categoryService,
  categoryImageService = null,
  brandService,
  brandImageService = null,
  productService,
  imageService,
  recommendationService,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
}) {
  const router = Router(),
    categories = createCatalogCategoryController({
      service: categoryService,
      categoryImageService,
    }),
    brands = createCatalogBrandController({
      service: brandService,
      brandImageService,
    }),
    products = createCatalogProductController({
      productService,
      imageService,
      recommendationService,
    });
  router.use(
    authenticateAdmin,
    authorizeRoles(ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF)
  );
  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  const protectedJson = [requireTrustedOrigin, csrfProtection, requireJson];
  const jsonMutation = [...protectedJson, json({ limit: STANDARD_JSON_LIMIT })];
  const adminDeleteMutation = [
    ...protectedJson,
    authorizeRoles(ADMIN_ROLES.ADMIN),
    json({ limit: STANDARD_JSON_LIMIT }),
  ];
  const adminJsonMutation = [
    ...protectedJson,
    authorizeRoles(ADMIN_ROLES.ADMIN),
    json({ limit: STANDARD_JSON_LIMIT }),
  ];
  const largeJsonMutation = [
    ...protectedJson,
    json({ limit: LARGE_CATALOG_JSON_LIMIT }),
  ];
  router.get("/categories", categories.list);
  router.post("/categories", ...jsonMutation, categories.create);
  router.put("/categories/order", ...jsonMutation, categories.reorder);
  router.put("/categories/:id", ...jsonMutation, categories.update);
  router.post("/categories/:id/archive", ...jsonMutation, categories.archive);
  router.delete("/categories/:id", ...adminDeleteMutation, categories.delete);
  router.post(
    "/categories/:id/reactivate",
    ...jsonMutation,
    categories.reactivate
  );
  if (categoryImageService) {
    router.get("/categories/images/:imageId/:rendition", categories.readImage);
    router.post(
      "/categories/:id/image",
      requireTrustedOrigin,
      csrfProtection,
      categoryImageUpload,
      categories.uploadImage
    );
    router.delete("/categories/:id/image", ...jsonMutation, categories.removeImage);
  }
  router.get("/brands", brands.list);
  router.post("/brands", ...jsonMutation, brands.create);
  router.put("/brands/:id", ...jsonMutation, brands.update);
  router.post("/brands/:id/archive", ...jsonMutation, brands.archive);
  router.delete("/brands/:id", ...adminDeleteMutation, brands.delete);
  router.post("/brands/:id/reactivate", ...jsonMutation, brands.reactivate);
  if (brandImageService) {
    /* Four segments, so it cannot collide with /brands/:id/logo (three) or
       /brands/:id (two). Read-only, so the router-level admin+staff
       authentication is the whole guard it needs. */
    router.get("/brands/images/:imageId/:rendition", brands.readLogo);
    /* Multipart, so requireJson and the json body parser are deliberately
       absent -- the same shape the product and content image uploads use.
       Origin and CSRF protection still apply, and the router-level
       admin+staff authorisation above covers both, matching the rest of
       Brand editing. */
    router.post(
      "/brands/:id/logo",
      requireTrustedOrigin,
      csrfProtection,
      brandLogoUpload,
      brands.uploadLogo
    );
    router.delete("/brands/:id/logo", ...jsonMutation, brands.removeLogo);
  }
  router.get("/products", products.list);
  router.post("/products", ...largeJsonMutation, products.create);
  router.get("/products/:id/activation-issues", products.activationIssues);
  router.get("/products/:id", products.get);
  router.put("/products/:id", ...largeJsonMutation, products.update);
  router.put("/products/:id/quick-facts", ...jsonMutation, products.quickFacts);
  router.put(
    "/products/:id/configuration",
    ...largeJsonMutation,
    products.configuration
  );
  router.patch(
    "/products/:id/variants/:variantId/sku",
    ...adminJsonMutation,
    products.updateVariantSku
  );
  router.post(
    "/products/:id/sellable-mode",
    ...adminJsonMutation,
    products.convertSellableMode
  );
  router.delete(
    "/products/:id/option-types/:optionTypeId/values/:optionValueId",
    ...adminDeleteMutation,
    products.deleteOptionValue
  );
  router.delete(
    "/products/:id/option-types/:optionTypeId",
    ...adminDeleteMutation,
    products.deleteOptionType
  );
  router.post(
    "/products/:id/variants",
    ...jsonMutation,
    products.createVariant
  );
  router.put(
    "/products/:id/variants/:variantId",
    ...jsonMutation,
    products.updateVariant
  );
  router.delete(
    "/products/:id/variants/:variantId",
    ...adminDeleteMutation,
    products.deleteVariant
  );
  router.post(
    "/products/:id/variants/remove-all",
    ...adminJsonMutation,
    products.removeAllVariants
  );
  for (const action of ["archive", "reactivate"]) {
    router.post(
      `/products/:id/variants/:variantId/${action}`,
      ...jsonMutation,
      (request, response, next) => {
        request.params.action = action;
        return products.setVariantActive(request, response, next);
      }
    );
  }
  router.put(
    "/products/:id/complete-look",
    ...jsonMutation,
    products.completeLook
  );
  router.get(
    "/products/:id/set-components/search",
    products.searchSetComponents
  );
  router.put(
    "/products/:id/set-configuration",
    ...jsonMutation,
    products.setConfiguration
  );
  router.get("/products/:id/similar", products.similar);
  router.delete(
    "/products/:id",
    ...adminDeleteMutation,
    products.deleteProduct
  );
  router.post(
    "/products/:id/images",
    requireTrustedOrigin,
    csrfProtection,
    productImageUpload,
    products.addImage
  );
  router.put(
    "/products/:id/images/order",
    ...jsonMutation,
    products.reorderImages
  );
  router.put(
    "/products/:id/images/:imageId",
    requireTrustedOrigin,
    csrfProtection,
    productImageUpload,
    products.replaceImage
  );
  router.delete(
    "/products/:id/images/:imageId",
    ...jsonMutation,
    products.archiveImage
  );
  router.post(
    "/products/:id/images/:imageId/restore",
    ...jsonMutation,
    products.restoreImage
  );
  router.get("/images/:imageId/:rendition", products.readImage);
  for (const action of ["activate", "archive", "restore", "draft"]) {
    router.post(
      `/products/:id/${action}`,
      ...jsonMutation,
      (request, response, next) => {
        request.params.action = action;
        return products.transition(request, response, next);
      }
    );
  }
  return router;
}
