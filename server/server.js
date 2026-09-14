import { S3Client } from "@aws-sdk/client-s3";
import { config as loadEnvironment } from "dotenv";
import { createServer as createHttpServer } from "node:http";
import { createApp } from "./app.js";
import { createPool } from "./config/db.js";
import { loadConfig } from "./config/env.js";
import { startMaintenanceService } from "./services/maintenanceService.js";
import { createLocalImageStorageAdapter } from "./services/localImageStorageAdapter.js";
import { createR2ImageStorageAdapters } from "./services/r2ImageStorageAdapter.js";
import { createCatalogImageCleanupService } from "./services/catalogImageCleanupService.js";
import { createContentImageCleanupService } from "./services/contentImageCleanupService.js";
import { createBrandImageCleanupService } from "./services/brandImageCleanupService.js";
import { createCategoryImageCleanupService } from "./services/categoryImageCleanupService.js";
import { createEmailProvider } from "./services/emailProviderFactory.js";
import { createEmailPayloadCrypto } from "./utils/emailPayloadCrypto.js";
import { createEmailDeliveryService } from "./services/emailDeliveryService.js";
import { startEmailDeliveryWorker } from "./services/emailDeliveryWorker.js";
import { createRealtimeWebSocketServer } from "./realtime/webSocketServer.js";
import { SESSION_COOKIE_NAME } from "./controllers/adminAuthController.js";

async function startServer() {
  loadEnvironment();
  const config = loadConfig();
  const pool = createPool(config.database);
  /* Under R2 every image family gets its own prefix: storage keys are unique
     per image table but nothing makes them unique across tables, and each
     cleanup sweeper only ever checks its own table. Separate namespaces make a
     cross-family delete impossible instead of merely improbable. Under local
     storage the existing two roots are kept exactly as they are, so brand and
     category keep sharing the content adapter through createApp's defaults and
     no file already on disk is orphaned. */
  let imageStorage;
  let contentImageStorage;
  let brandImageStorage;
  let categoryImageStorage;
  if (config.imageStorage.provider === "r2") {
    const r2Client = new S3Client({
      region: config.imageStorage.region,
      endpoint: config.imageStorage.endpoint,
      credentials: {
        accessKeyId: config.imageStorage.accessKeyId,
        secretAccessKey: config.imageStorage.secretAccessKey,
      },
      maxAttempts: config.imageStorage.maxAttempts,
    });
    const adapters = createR2ImageStorageAdapters({
      client: r2Client,
      bucket: config.imageStorage.bucket,
      timeoutMilliseconds: config.imageStorage.operationTimeoutMilliseconds,
    });
    imageStorage = adapters.catalog;
    contentImageStorage = adapters.content;
    brandImageStorage = adapters.brand;
    categoryImageStorage = adapters.category;
  } else {
    imageStorage = createLocalImageStorageAdapter({
      rootDirectory: config.catalog.imageStorageDirectory,
    });
    contentImageStorage = createLocalImageStorageAdapter({
      rootDirectory: config.content.imageStorageDirectory,
    });
    brandImageStorage = contentImageStorage;
    categoryImageStorage = contentImageStorage;
  }
  await Promise.all([
    imageStorage.initialize(),
    contentImageStorage.initialize(),
  ]);
  let emailProvider = null;
  let emailDeliveryService = null;
  let stopEmailWorker = () => {};
  if (config.email.enabled) {
    emailProvider = createEmailProvider(config.email);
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
    brandImageStorage,
    categoryImageStorage,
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
  /* Each sweeper gets the adapter for the family it sweeps. That matters under
     R2, where the four namespaces are what keep one family's sweeper -- whose
     attachment guard only ever consults its own image table -- from deleting an
     object another family still references. Under local storage brand and
     category resolve to the content adapter, preserving the single shared root
     that is already on disk. */
  const brandImageCleanupService = createBrandImageCleanupService({
    pool,
    imageStorage: brandImageStorage,
  });
  const categoryImageCleanupService = createCategoryImageCleanupService({
    pool,
    imageStorage: categoryImageStorage,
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
