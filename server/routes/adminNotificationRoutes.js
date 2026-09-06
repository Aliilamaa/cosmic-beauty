import { Router } from "express";
import { createAdminNotificationController } from "../controllers/adminNotificationController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createAdminNotificationRoutes({
  adminNotificationService,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
}) {
  const router = Router();
  const controller = createAdminNotificationController({
    adminNotificationService,
  });
  // Both roles have a bell; each sees only their own rows.
  router.use(
    authenticateAdmin,
    authorizeRoles(ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF)
  );
  router.get("/", controller.list);
  // Mutations follow the project's write conventions. There is deliberately no
  // create route: notifications originate only inside Order placement and
  // login, never from a client.
  router.patch(
    "/:id/read",
    requireTrustedOrigin,
    csrfProtection,
    controller.markRead
  );
  router.post(
    "/read-all",
    requireTrustedOrigin,
    csrfProtection,
    controller.markAllRead
  );
  router.patch(
    "/:id/unread",
    requireTrustedOrigin,
    csrfProtection,
    controller.markUnread
  );
  router.post(
    "/:id/dismiss",
    requireTrustedOrigin,
    csrfProtection,
    controller.dismiss
  );
  return router;
}
