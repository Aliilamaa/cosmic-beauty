import { Router } from "express";
import { createHealthController } from "../controllers/healthController.js";

export function createHealthRoutes({
  pool,
  readiness = null,
  authenticateAdmin,
}) {
  const router = Router();
  const healthController = createHealthController({ pool, readiness });

  /* Liveness and admission answer from process state alone, so they stay public.
     Only db-health queries PostgreSQL, so only it is authenticated: an anonymous
     flood must not be able to drain the pool checkout and login share. */
  router.get("/health", healthController.getApiHealth);
  router.get("/ready", healthController.getReadiness);
  router.get(
    "/db-health",
    healthController.refuseWhileShuttingDown,
    authenticateAdmin,
    healthController.getDatabaseHealth
  );

  return router;
}
