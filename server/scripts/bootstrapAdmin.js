import { config as loadEnvironment } from "dotenv";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createPool } from "../config/db.js";
import { loadConfig } from "../config/env.js";
import { createAdminUserService } from "../services/adminUserService.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { createResendEmailProvider } from "../services/resendEmailProvider.js";
import { createConsoleEmailProvider } from "../services/consoleEmailProvider.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";

loadEnvironment();
const config = loadConfig();
const pool = createPool(config.database);
const prompt = createInterface({ input: stdin, output: stdout });

try {
  if (!config.email.enabled) {
    throw new Error(
      "Transactional email must be configured before bootstrapping an Admin."
    );
  }
  const count = await pool.query(
    "SELECT count(*)::integer AS count FROM admin_users"
  );
  if (count.rows[0].count !== 0) {
    throw new Error(
      "Bootstrap is allowed only when no Admin or Staff users exist."
    );
  }
  const name = await prompt.question("Initial Admin name: ");
  const username = await prompt.question("Initial Admin username: ");
  const email = await prompt.question("Initial Admin email: ");
  const confirmation = await prompt.question(
    "Create the initial Admin? Type CREATE: "
  );
  if (confirmation !== "CREATE") throw new Error("Bootstrap cancelled.");

  const emailProvider =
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
  const emailDeliveryService = createEmailDeliveryService({
    pool,
    emailProvider,
    payloadCrypto: createEmailPayloadCrypto(config.email.payloadEncryptionKey),
  });
  const service = createAdminUserService({
    pool,
    clientUrl: config.clientUrl,
    authConfig: config.auth,
    emailDeliveryService,
  });
  await service.createBootstrapUser({
    name,
    username,
    email,
    role: "admin",
    actorUserId: null,
  });
  stdout.write("Initial Admin created. Password setup email queued.\n");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  prompt.close();
  await pool.end();
}
