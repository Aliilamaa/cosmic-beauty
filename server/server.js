import { config as loadEnvironment } from "dotenv";
import { createServer as createHttpServer } from "node:http";
import { createApp } from "./app.js";
import { createPool } from "./config/db.js";
import { loadConfig } from "./config/env.js";
import { startMaintenanceService } from "./services/maintenanceService.js";
import { createLocalImageStorageAdapter } from "./services/localImageStorageAdapter.js";
import { createCatalogImageCleanupService } from "./services/catalogImageCleanupService.js";
import { createContentImageCleanupService } from "./services/contentImageCleanupService.js";
import { createBrandImageCleanupService } from "./services/brandImageCleanupService.js";
import { createCategoryImageCleanupService } from "./services/categoryImageCleanupService.js";
import { createResendEmailProvider } from "./services/resendEmailProvider.js";
import { createConsoleEmailProvider } from "./services/consoleEmailProvider.js";
import { createEmailPayloadCrypto } from "./utils/emailPayloadCrypto.js";
import { createEmailDeliveryService } from "./services/emailDeliveryService.js";
import { startEmailDeliveryWorker } from "./services/emailDeliveryWorker.js";
import { createRealtimeWebSocketServer } from "./realtime/webSocketServer.js";
import { SESSION_COOKIE_NAME } from "./controllers/adminAuthController.js";

async function startServer() {
  loadEnvironment();
  const config = loadConfig();
  const pool = createPool(config.database);
  const imageStorage = createLocalImageStorageAdapter({
    rootDirectory: config.catalog.imageStorageDirectory,
  });
  const contentImageStorage = createLocalImageStorageAdapter({
    rootDirectory: config.content.imageStorageDirectory,
  });
  await Promise.all([
    imageStorage.initialize(),
    contentImageStorage.initialize(),
  ]);
  let emailProvider = null;
  let emailDeliveryService = null;
  let stopEmailWorker = () => {};
  if (config.email.enabled) {
    emailProvider =
      config.email.provider === "console"
        ? createConsoleEmailProvider()
        : createResendEmailProvider({
            apiKey: config.email.apiKey,
            fromName: config.email.fromName,
            fromAddress: config.email.fromAddress,
            replyToAddress: config.email.replyToAddress,
            webhookSigningSecret: config.email.webhookSigningSecret,
            timeoutMilliseconds: config.email.providerTimeoutMilliseconds,
          });
    emailDeliveryService = createEmailDeliveryService({
      pool,
      emailProvider,
      payloadCrypto: createEmailPayloadCrypto(
        config.email.payloadEncryptionKey
      ),
    });
  }
  const app = createApp({
    clientUrl: config.clientUrl,
    pool,
    authConfig: config.auth,
    imageStorage,
    contentImageStorage,
    emailProvider,
    emailDeliveryService,
    trustProxyMode: config.trustProxyMode,
  });
  const imageCleanupService = createCatalogImageCleanupService({
    pool,
    imageStorage,
  });
  const contentImageCleanupService = createContentImageCleanupService({
    pool,
    imageStorage: contentImageStorage,
  });
  /* Brand logos deliberately share the content image adapter and directory
     rather than taking a third storage root: the keyspace is uuid-based, so
     two features under one root cannot collide, and it avoids a new
     environment variable and a new directory to provision at deploy time. */
  const brandImageCleanupService = createBrandImageCleanupService({
    pool,
    imageStorage: contentImageStorage,
  });
  const categoryImageCleanupService = createCategoryImageCleanupService({
    pool,
    imageStorage: contentImageStorage,
  });
  const stopMaintenance = startMaintenanceService({
    pool,
    imageCleanupService,
    contentImageCleanupService,
    brandImageCleanupService,
    categoryImageCleanupService,
    emailDeliveryService,
  });
  if (emailDeliveryService) {
    stopEmailWorker = startEmailDeliveryWorker({
      emailDeliveryService,
      pollMilliseconds: config.email.workerPollMilliseconds,
    });
  }

  const server = createHttpServer(app);
  const realtimeServer = createRealtimeWebSocketServer({
    server,
    publisher: app.locals.realtime.publisher,
    clientUrl: config.clientUrl,
    sessionCookieName: SESSION_COOKIE_NAME,
    authenticateSession: app.locals.realtime.authenticateSession,
    validateSession: app.locals.realtime.validateSession,
  });
  server.listen(config.port, () => {
    console.log(
      `Cosmic Beauty server running on http://localhost:${config.port}`
    );
  });

  let isShuttingDown = false;

  async function shutdown(signal) {
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;
    realtimeServer.close();
    stopMaintenance();
    stopEmailWorker();
    console.log(`${signal} received. Shutting down Cosmic Beauty server.`);

    server.close(async (serverError) => {
      try {
        await pool.end();
      } catch (databaseError) {
        console.error(
          "Failed to close PostgreSQL pool:",
          databaseError.message
        );
        process.exitCode = 1;
      }

      if (serverError) {
        console.error("Failed to close HTTP server:", serverError.message);
        process.exitCode = 1;
      }
    });
  }

  server.on("error", async (error) => {
    console.error("Failed to start Cosmic Beauty server:", error.message);
    await pool.end();
    process.exitCode = 1;
  });

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

await startServer().catch((error) => {
  console.error("Cosmic Beauty server startup failed:", error.message);
  process.exitCode = 1;
});
