import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { errorHandler } from "./middleware/errorHandler.js";
import { createAuthenticateAdmin } from "./middleware/authenticateAdmin.js";
import { createCsrfProtection } from "./middleware/csrfProtection.js";
import { notFound } from "./middleware/notFound.js";
import { createRequireTrustedOrigin } from "./middleware/requireTrustedOrigin.js";
import { SESSION_COOKIE_NAME } from "./controllers/adminAuthController.js";
import { createAdminAuthRoutes } from "./routes/adminAuthRoutes.js";
import { createAdminUserRoutes } from "./routes/adminUserRoutes.js";
import { createHealthRoutes } from "./routes/healthRoutes.js";
import { createStoreDetailsRoutes } from "./routes/storeDetailsRoutes.js";
import { createAdminUserService } from "./services/adminUserService.js";
import { createAuthService } from "./services/authService.js";
import { createLoginRateLimitService } from "./services/loginRateLimitService.js";
import { createStoreDetailsService } from "./services/storeDetailsService.js";

const REQUEST_BODY_LIMIT = "100kb";

function createCorsOptions(clientUrl) {
  return {
    credentials: true,
    origin(requestOrigin, callback) {
      const isAllowed = !requestOrigin || requestOrigin === clientUrl;
      callback(null, isAllowed);
    },
  };
}

export function createApp({ clientUrl, pool, authConfig }) {
  const app = express();
  const rateLimitService = createLoginRateLimitService({
    pool,
    hmacKey: authConfig.rateLimitHmacKey,
  });
  const authService = createAuthService({ pool, authConfig, rateLimitService });
  const adminUserService = createAdminUserService({
    pool,
    clientUrl,
    authConfig,
  });
  const storeDetailsService = createStoreDetailsService({ pool });
  const authenticateAdmin = createAuthenticateAdmin({
    authService,
    cookieName: SESSION_COOKIE_NAME,
  });
  const csrfProtection = createCsrfProtection({ authService });
  const requireTrustedOrigin = createRequireTrustedOrigin(clientUrl);

  app.use(helmet());
  app.use(cors(createCorsOptions(clientUrl)));
  app.use(express.json({ limit: REQUEST_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: REQUEST_BODY_LIMIT }));
  app.use(cookieParser());

  app.use("/api", createHealthRoutes({ pool }));
  app.use(
    "/api/admin/auth",
    createAdminAuthRoutes({
      authService,
      authConfig,
      authenticateAdmin,
      csrfProtection,
      requireTrustedOrigin,
    })
  );
  app.use(
    "/api/admin/users",
    createAdminUserRoutes({
      adminUserService,
      authenticateAdmin,
      csrfProtection,
      requireTrustedOrigin,
    })
  );
  app.use(
    "/api/admin/store-details",
    createStoreDetailsRoutes({
      storeDetailsService,
      authenticateAdmin,
      csrfProtection,
      requireTrustedOrigin,
    })
  );

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
