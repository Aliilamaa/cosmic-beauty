import express, { Router } from "express";
import {
  createAdminOrderController,
  createPublicOrderController,
} from "../controllers/orderController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { requireJson } from "../middleware/validateRequest.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createPublicOrderRoutes({ orderService }) {
  const router = Router();
  const controller = createPublicOrderController({ orderService });
  router.post(
    "/",
    express.json({ limit: "32kb" }),
    requireJson,
    controller.create
  );
  return router;
}

export function createAdminOrderRoutes({
  orderService,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
}) {
  const router = Router();
  const controller = createAdminOrderController({ orderService });
  router.use(
    authenticateAdmin,
    authorizeRoles(ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF)
  );
  router.get("/", controller.list);
  router.get("/:id", controller.detail);
  router.patch(
    "/:id/status",
    authorizeRoles(ADMIN_ROLES.ADMIN),
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.status
  );
  router.patch(
    "/:id/payment",
    authorizeRoles(ADMIN_ROLES.ADMIN),
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.payment
  );
  router.patch(
    "/:id/refund",
    authorizeRoles(ADMIN_ROLES.ADMIN),
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.refund
  );
  return router;
}
