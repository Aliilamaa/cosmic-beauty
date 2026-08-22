import { Router } from "express";
import { createStoreDetailsController } from "../controllers/storeDetailsController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { requireJson } from "../middleware/validateRequest.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createStoreDetailsRoutes({
  storeDetailsService,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
}) {
  const router = Router();
  const controller = createStoreDetailsController({ storeDetailsService });
  router.use(authenticateAdmin, authorizeRoles(ADMIN_ROLES.ADMIN));
  router.get("/", controller.get);
  router.put(
    "/",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.save
  );
  return router;
}
