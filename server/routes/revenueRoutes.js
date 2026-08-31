import { Router } from "express";
import { createRevenueController } from "../controllers/revenueController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createRevenueRoutes({ revenueService, authenticateAdmin }) {
  const router = Router();
  const controller = createRevenueController({ revenueService });
  // Revenue is financial analysis, so it inherits the ledger's stricter rule:
  // Admin only, on read as well as anything else. There are no write routes.
  router.use(authenticateAdmin, authorizeRoles(ADMIN_ROLES.ADMIN));
  router.get("/", controller.monthly);
  return router;
}
