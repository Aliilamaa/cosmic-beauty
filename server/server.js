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
import { createDeploymentReadinessService } from "./services/deploymentReadinessService.js";
import { startRuntime } from "./runtime.js";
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
  let storageClient = null;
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
    storageClient = r2Client;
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
  /* The application starts NOT READY. runtime.js is the only thing that flips it,
     and only after every startup checkpoint has passed. */
  const readiness = { ready: false, shuttingDown: false };
  const app = createApp({
    clientUrl: config.clientUrl,
    publicApiUrl: config.publicApiUrl,
    pool,
    authConfig: config.auth,
    readiness,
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
  /* Thunks, not invocations: both factories schedule their first run with
     setImmediate the moment they are called, so nothing may call them until the
     readiness checks have passed. runtime.js owns that ordering. */
  const startMaintenance = () =>
    startMaintenanceService({
      pool,
      imageCleanupService,
      contentImageCleanupService,
      brandImageCleanupService,
      categoryImageCleanupService,
      emailDeliveryService,
    });
  const startEmailWorker = () =>
    emailDeliveryService
      ? startEmailDeliveryWorker({
          emailDeliveryService,
          pollMilliseconds: config.email.workerPollMilliseconds,
        })
      : () => Promise.resolve();

  const server = createHttpServer(app);
  const realtimeServer = createRealtimeWebSocketServer({
    server,
    publisher: app.locals.realtime.publisher,
    clientUrl: config.clientUrl,
    sessionCookieName: SESSION_COOKIE_NAME,
    authenticateSession: app.locals.realtime.authenticateSession,
    validateSession: app.locals.realtime.validateSession,
  });

  const readinessService = createDeploymentReadinessService({
    pool,
    config,
    imageStorage,
  });

  await startRuntime({
    config,
    pool,
    app,
    server,
    realtimeServer,
    readinessService,
    storageClient,
    startMaintenance,
    startEmailWorker,
  });
}

await startServer().catch((error) => {
  console.error("Cosmic Beauty server startup failed:", error.message);
  process.exitCode = 1;
});
