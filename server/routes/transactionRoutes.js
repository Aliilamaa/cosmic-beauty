import { Router } from "express";
import { createTransactionController } from "../controllers/transactionController.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export function createTransactionRoutes({
  transactionService,
  authenticateAdmin,
}) {
  const router = Router();
  const controller = createTransactionController({ transactionService });
  // Stricter than Orders: the financial ledger is Admin-only, so Staff are
  // rejected on read as well as on any mutation. There are no write routes.
  router.use(authenticateAdmin, authorizeRoles(ADMIN_ROLES.ADMIN));
  router.get("/", controller.list);
  router.get("/:id", controller.detail);
  return router;
}
