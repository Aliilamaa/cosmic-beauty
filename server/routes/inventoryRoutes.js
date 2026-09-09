import { Router } from "express";
import { createInventoryController } from "../controllers/inventoryController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { requireJson } from "../middleware/validateRequest.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";
export function createInventoryRoutes({
  inventoryService,
  authenticateAdmin,
  csrfProtection,
  requireTrustedOrigin,
}) {
  const router = Router(),
    controller = createInventoryController({ service: inventoryService });
  router.use(
    authenticateAdmin,
    authorizeRoles(ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF)
  );
  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  router.get("/", controller.list);
  router.get("/:variantId/history", controller.history);
  router.post(
    "/:variantId/adjustments",
    requireTrustedOrigin,
    requireJson,
    csrfProtection,
    controller.adjust
  );
  router.put(
    "/:variantId/low-stock-threshold",
    requireTrustedOrigin,
    csrfProtection,
    requireJson,
    controller.updateLowStockThreshold
  );
  return router;
}
