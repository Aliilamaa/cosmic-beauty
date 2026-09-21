import express, { Router } from "express";
import {
  createAdminOrderController,
  createPublicOrderController,
} from "../controllers/orderController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { requireJson } from "../middleware/validateRequest.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createPublicOrderRoutes({ orderService, getClientAddress }) {
  const router = Router();
  const controller = createPublicOrderController({
    orderService,
    getClientAddress,
  });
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
  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  router.get("/", controller.list);
  router.get("/:id", controller.detail);
  /* Fulfilment, not money: Confirm, Cancel, dispatch, delivery and Delivery
     Failed all go through this one route, and updateStatus itself hard-refuses
     `refunded` before touching anything -- see REFUND_REQUIRES_REFUND_ACTION
     in orderService.js. That refusal is what makes it safe for this route to
     inherit the router's admin+staff guard rather than carrying its own
     narrower one: the reachable target set is exactly the five fulfilment
     states Staff are meant to drive, and money stays behind the two routes
     below, which keep their admin-only guard. */
  router.patch(
    "/:id/status",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.status
  );
  /* Confirming returned stock is warehouse work, not money: it moves
     inventory and nothing else, so it sits with the fulfilment route under
     the router's admin+staff guard. */
  router.patch(
    "/:id/returned-stock",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.returnedStock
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
