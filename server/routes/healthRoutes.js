import { Router } from "express";
import { createHealthController } from "../controllers/healthController.js";

export function createHealthRoutes({ pool, readiness = null }) {
  const router = Router();
  const healthController = createHealthController({ pool, readiness });

  router.get("/health", healthController.getApiHealth);
  router.get("/ready", healthController.getReadiness);
  router.get("/db-health", healthController.getDatabaseHealth);

  return router;
}
