import { Router } from "express";
import { createAdminUserController } from "../controllers/adminUserController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { requireJson } from "../middleware/validateRequest.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createAdminUserRoutes({
  adminUserService,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
  authConfig,
}) {
  const router = Router();
  const controller = createAdminUserController({
    adminUserService,
    authConfig,
  });

  router.use(authenticateAdmin, authorizeRoles(ADMIN_ROLES.ADMIN));
  router.get("/", controller.list);
  router.post(
    "/",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.create
  );
  router.patch(
    "/:id/password",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.setPassword
  );
  router.patch(
    "/:id/username",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.changeUsername
  );
  router.patch(
    "/:id/name",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.changeName
  );
  router.patch(
    "/:id/email",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.changeEmail
  );
  router.patch(
    "/:id/role",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.changeRole
  );
  router.post(
    "/:id/reset-email",
    requireTrustedOrigin,
    csrfProtection,
    controller.resetLink
  );
  router.post(
    "/:id/deactivate",
    requireTrustedOrigin,
    csrfProtection,
    controller.deactivate
  );
  router.post(
    "/:id/reactivate",
    requireTrustedOrigin,
    csrfProtection,
    controller.reactivate
  );
  return router;
}
