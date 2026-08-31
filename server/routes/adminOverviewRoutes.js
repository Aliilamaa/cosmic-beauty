import { Router } from "express";
import { createAdminOverviewController } from "../controllers/adminOverviewController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createAdminOverviewRoutes({
  adminOverviewService,
  authenticateAdmin,
}) {
  const router = Router();
  const controller = createAdminOverviewController({ adminOverviewService });
  // Shared by both roles, exactly like Orders and Inventory. What each role
  // receives is decided server-side by the service projection.
  router.use(
    authenticateAdmin,
    authorizeRoles(ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF)
  );
  // No query parameters: nothing to validate, nothing to abuse.
  router.get("/", controller.overview);
  return router;
}
