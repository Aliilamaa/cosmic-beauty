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
import { createCatalogRoutes } from "./routes/catalogRoutes.js";
import { createInventoryRoutes } from "./routes/inventoryRoutes.js";
import { createEmailWebhookRoutes } from "./routes/emailWebhookRoutes.js";
import { createStorefrontRoutes } from "./routes/storefrontRoutes.js";
import { createTransactionRoutes } from "./routes/transactionRoutes.js";
import { createRevenueRoutes } from "./routes/revenueRoutes.js";
import { createAdminOverviewRoutes } from "./routes/adminOverviewRoutes.js";
import { createAdminOverviewService } from "./services/adminOverviewService.js";
import { createAdminNotificationRoutes } from "./routes/adminNotificationRoutes.js";
import { createAdminNotificationService } from "./services/adminNotificationService.js";
import { createTrackOrderService } from "./services/trackOrderService.js";
import { createTransactionService } from "./services/transactionService.js";
import { createRevenueService } from "./services/revenueService.js";
import { createContentService } from "./services/contentService.js";
import { createContentImageService } from "./services/contentImageService.js";
import { createBrandImageService } from "./services/brandImageService.js";
import { createCategoryImageService } from "./services/categoryImageService.js";
import { createContentRoutes } from "./routes/contentRoutes.js";
import { createPublicContentRoutes } from "./routes/publicContentRoutes.js";
import { createAdminUserService } from "./services/adminUserService.js";
import { createAuthService } from "./services/authService.js";
import {
  createLoginRateLimitService,
  createOrderRateLimitService,
  createTrackOrderRateLimitService,
  createPasswordRecoveryRateLimitService,
} from "./services/loginRateLimitService.js";
import { createStoreDetailsService } from "./services/storeDetailsService.js";
import { createCatalogCategoryService } from "./services/catalogCategoryService.js";
import { createCatalogBrandService } from "./services/catalogBrandService.js";
import { createCatalogProductService } from "./services/catalogProductService.js";
import { createCatalogImageService } from "./services/catalogImageService.js";
import { createInventoryService } from "./services/inventoryService.js";
import { createRecommendationService } from "./services/recommendationService.js";
import { createStorefrontService } from "./services/storefrontService.js";
import { createStorefrontCartService } from "./services/storefrontCartService.js";
import { assertImageStorageAdapter } from "./services/imageStorageAdapter.js";
import { createGetClientAddress } from "./utils/clientAddress.js";
import { createOrderService } from "./services/orderService.js";
import {
  createAdminOrderRoutes,
  createPublicOrderRoutes,
} from "./routes/orderRoutes.js";
import { createRealtimePublisher } from "./realtime/realtimePublisher.js";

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

export function createApp({
  clientUrl,
  publicApiUrl = null,
  pool,
  authConfig,
  imageStorage,
  /* Existing callers -- and every test that builds an app directly -- get an
     already-ready app, so mounting the gate changes nothing for them. runtime.js
     passes a real object it flips itself. */
  readiness = { ready: true, shuttingDown: false },
  contentImageStorage = null,
  /* Under R2 each image family gets its own namespaced adapter, because
     storage keys are unique per table but not across tables and each cleanup
     sweeper only checks its own. They default to the content adapter so the
     local filesystem layout -- one shared root for content, brand and
     category -- stays exactly as it is and no existing caller has to change. */
  brandImageStorage = contentImageStorage,
  categoryImageStorage = contentImageStorage,
  emailProvider = null,
  emailDeliveryService = null,
  realtimePublisher = null,
  trustProxyMode = "none",
}) {
  assertImageStorageAdapter(imageStorage);
  if (contentImageStorage) assertImageStorageAdapter(contentImageStorage);
  if (brandImageStorage) assertImageStorageAdapter(brandImageStorage);
  if (categoryImageStorage) assertImageStorageAdapter(categoryImageStorage);
  const app = express();
  /* Only the local NGINX hop is ever trusted -- never all proxies, private
     networks, hop counts or arbitrary forwarded chains. */
  app.set("trust proxy", trustProxyMode === "loopback" ? "loopback" : false);
  const realtime = realtimePublisher ?? createRealtimePublisher();
  const rateLimitService = createLoginRateLimitService({
    pool,
    hmacKey: authConfig.rateLimitHmacKey,
  });
  const passwordRecoveryRateLimitService =
    createPasswordRecoveryRateLimitService({
      pool,
      hmacKey: authConfig.rateLimitHmacKey,
    });
  const orderRateLimitService = createOrderRateLimitService({
    pool,
    hmacKey: authConfig.rateLimitHmacKey,
  });
  const trackOrderRateLimitService = createTrackOrderRateLimitService({
    pool,
    hmacKey: authConfig.rateLimitHmacKey,
  });
  const adminNotificationService = createAdminNotificationService({
    pool,
    realtimePublisher: realtime,
  });
  const authService = createAuthService({ pool, authConfig, rateLimitService });
  const adminUserService = createAdminUserService({
    pool,
    clientUrl,
    authConfig,
    emailDeliveryService,
    passwordRecoveryRateLimitService,
  });
  const storeDetailsService = createStoreDetailsService({ pool });
  const authenticateAdmin = createAuthenticateAdmin({
    authService,
    cookieName: SESSION_COOKIE_NAME,
  });
  const csrfProtection = createCsrfProtection({ authService });
  const requireTrustedOrigin = createRequireTrustedOrigin(clientUrl);
  const getClientAddress = createGetClientAddress({ trustProxyMode });

  app.use(helmet());
  app.use(cors(createCorsOptions(clientUrl)));
  app.use(cookieParser());

  /* The application starts NOT READY and stays that way until runtime.js has proved
     every startup checkpoint. Binding early is deliberate: a closed port can only
     produce a connection refusal, so /api/ready could never actually answer the 503
     its contract promises. */
  app.locals.readiness = readiness;

  /* Mounted before the gate so the bypass is structural rather than a path allowlist
     that could drift from the routes it is meant to exempt. All three are GETs, so
     sitting ahead of the body parsers costs nothing. */
  app.use("/api", createHealthRoutes({ pool, readiness, authenticateAdmin }));

  /* Nothing that touches business data is admitted until startup completes, and
     admission is withdrawn the instant shutdown begins. */
  app.use((_request, response, next) =>
    readiness.ready
      ? next()
      : response
          .status(503)
          .json({ status: "error", message: "Service unavailable" })
  );

  if (emailProvider && emailDeliveryService) {
    app.use(
      "/api/webhooks/resend",
      createEmailWebhookRoutes({ emailProvider, emailDeliveryService })
    );
  }

  const categoryImageService = categoryImageStorage
    ? createCategoryImageService({ pool, imageStorage: categoryImageStorage })
    : null;
  const categoryService = createCatalogCategoryService({
    pool,
    categoryImages: categoryImageService,
  });
  /* Brand logos share the content image adapter and directory -- one root,
     uuid keys, no extra environment variable. The Brand service takes the
     image service so that deleting a Brand can detach its logo inside the
     same transaction; the ON DELETE RESTRICT foreign key would otherwise
     refuse the delete. No logo routes are mounted yet. */
  const brandImageService = brandImageStorage
    ? createBrandImageService({ pool, imageStorage: brandImageStorage })
    : null;
  const brandService = createCatalogBrandService({
    pool,
    brandImages: brandImageService,
  });
  const productService = createCatalogProductService({
    pool,
    realtimePublisher: realtime,
  });
  const imageService = createCatalogImageService({
    pool,
    imageStorage,
    realtimePublisher: realtime,
  });
  const inventoryService = createInventoryService({
    pool,
    realtimePublisher: realtime,
  });
  const recommendationService = createRecommendationService({ pool });
  const storefrontService = createStorefrontService({ pool });
  const cartService = createStorefrontCartService({ pool });
  const orderService = createOrderService({
    pool,
    publicApiUrl,
    clientUrl,
    emailDeliveryService,
    orderRateLimitService,
    adminNotificationService,
    realtimePublisher: realtime,
  });
  const trackOrderService = createTrackOrderService({
    pool,
    trackOrderRateLimitService,
  });
  const transactionService = createTransactionService({ pool });
  const revenueService = createRevenueService({ pool });
  const adminOverviewService = createAdminOverviewService({
    revenueService,
    orderService,
    inventoryService,
  });
  const contentService = contentImageStorage
    ? createContentService({ pool })
    : null;
  const contentImageService = contentImageStorage
    ? createContentImageService({ pool, imageStorage: contentImageStorage })
    : null;
  // The Node HTTP upgrade handler is attached in server.js, where the actual
  // HTTP server exists. Exposing only these narrow capabilities avoids making
  // the WebSocket layer construct a second authentication or service graph.
  app.locals.realtime = {
    publisher: realtime,
    authenticateSession: authService.authenticateSession,
    validateSession: authService.validateSession,
  };
  app.use(
    "/api/storefront",
    createStorefrontRoutes({
      storefrontService,
      cartService,
      brandImageService,
      categoryImageService,
      imageService,
      trackOrderService,
      contentService,
      getClientAddress,
    })
  );
  if (contentService && contentImageService) {
    app.use(
      "/api/storefront/content",
      createPublicContentRoutes({ contentService, contentImageService })
    );
  }
  app.use(
    "/api/storefront/orders",
    createPublicOrderRoutes({ orderService, getClientAddress })
  );
  /* Every Admin response carries operational or personal data, so none of it may
     sit in a shared browser cache or an intermediary. Set once at the prefix so a
     new Admin router cannot be added without it. */
  app.use("/api/admin", (_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  app.use(
    "/api/admin/catalog",
    createCatalogRoutes({
      categoryService,
      categoryImageService,
      brandService,
      brandImageService,
      productService,
      imageService,
      recommendationService,
      authenticateAdmin,
      csrfProtection,
      requireTrustedOrigin,
    })
  );

  app.use(express.json({ limit: REQUEST_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: REQUEST_BODY_LIMIT }));

  app.use(
    "/api/admin/auth",
    createAdminAuthRoutes({
      authService,
      adminUserService,
      authConfig,
      authenticateAdmin,
      csrfProtection,
      requireTrustedOrigin,
      getClientAddress,
    })
  );
  app.use(
    "/api/admin/inventory",
    createInventoryRoutes({
      inventoryService,
      authenticateAdmin,
      csrfProtection,
      requireTrustedOrigin,
    })
  );
  app.use(
    "/api/admin/orders",
    createAdminOrderRoutes({
      orderService,
      authenticateAdmin,
      csrfProtection,
      requireTrustedOrigin,
    })
  );
  app.use(
    "/api/admin/transactions",
    createTransactionRoutes({ transactionService, authenticateAdmin })
  );
  app.use(
    "/api/admin/revenue",
    createRevenueRoutes({ revenueService, authenticateAdmin })
  );
  app.use(
    "/api/admin/overview",
    createAdminOverviewRoutes({ adminOverviewService, authenticateAdmin })
  );
  app.use(
    "/api/admin/notifications",
    createAdminNotificationRoutes({
      adminNotificationService,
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
      authConfig,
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
  if (contentService && contentImageService) {
    app.use(
      "/api/admin/content",
      createContentRoutes({
        contentService,
        contentImageService,
        authenticateAdmin,
        csrfProtection,
        requireTrustedOrigin,
      })
    );
  }

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
