import { Router } from "express";
import { createAdminAuthController } from "../controllers/adminAuthController.js";
import { requireJson } from "../middleware/validateRequest.js";

export function createAdminAuthRoutes({
  authService,
  adminUserService,
  authConfig,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
  getClientAddress,
}) {
  const router = Router();
  const controller = createAdminAuthController({
    authService,
    adminUserService,
    authConfig,
    getClientAddress,
  });

  router.post("/login", requireTrustedOrigin, requireJson, controller.login);
  router.post(
    "/forgot-password",
    requireTrustedOrigin,
    requireJson,
    controller.forgotPassword
  );
  router.get("/session", authenticateAdmin, controller.session);
  router.post(
    "/logout",
    requireTrustedOrigin,
    authenticateAdmin,
    csrfProtection,
    controller.logout
  );
  router.post(
    "/setup-password",
    requireTrustedOrigin,
    requireJson,
    controller.setupPassword
  );
  router.post(
    "/reset-password",
    requireTrustedOrigin,
    requireJson,
    controller.resetPassword
  );
  router.post(
    "/change-password",
    requireTrustedOrigin,
    requireJson,
    authenticateAdmin,
    csrfProtection,
    controller.changePassword
  );

  return router;
}
