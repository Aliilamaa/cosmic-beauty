import { Router } from "express";
import { createContentController } from "../controllers/contentController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { contentImageUpload } from "../middleware/contentImageUpload.js";
import { requireJson } from "../middleware/validateRequest.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createContentRoutes({
  contentService,
  contentImageService,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
}) {
  const router = Router();
  const controller = createContentController({
    contentService,
    contentImageService,
  });
  const target = (name, handler) => (request, response, next) => {
    request.params.target = name;
    return handler(request, response, next);
  };
  router.use(authenticateAdmin, authorizeRoles(ADMIN_ROLES.ADMIN));

  router.get("/homepage", controller.getHomepage);
  router.put(
    "/homepage",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.saveHomepage
  );
  router.get("/about", controller.getAbout);
  router.put(
    "/about",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.saveAbout
  );
  router.get("/policies", controller.listPolicies);
  router.get("/policies/:slug", controller.getPolicy);
  router.get("/policies/:slug/versions/:version", controller.getPolicyVersion);
  router.post(
    "/policies/:slug/versions",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.publishPolicy
  );
  router.post(
    "/homepage/image",
    requireTrustedOrigin,
    csrfProtection,
    contentImageUpload,
    target("homepage", controller.uploadImage)
  );
  router.post(
    "/about/image",
    requireTrustedOrigin,
    csrfProtection,
    contentImageUpload,
    target("about", controller.uploadImage)
  );
  router.delete(
    "/homepage/image",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    target("homepage", controller.removeImage)
  );
  router.delete(
    "/about/image",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    target("about", controller.removeImage)
  );
  return router;
}
