import { Router } from "express";
import { createHealthController } from "../controllers/healthController.js";

export function createHealthRoutes({ pool }) {
  const router = Router();
  const healthController = createHealthController({ pool });

  router.get("/health", healthController.getApiHealth);
  router.get("/db-health", healthController.getDatabaseHealth);

  return router;
}
