import { config as loadEnvironment } from "dotenv";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createPool } from "../config/db.js";
import { loadConfig } from "../config/env.js";
import { createAdminUserService } from "../services/adminUserService.js";
import { normalizeEmail } from "../utils/validation.js";

loadEnvironment();
const config = loadConfig();
const pool = createPool(config.database);
const prompt = createInterface({ input: stdin, output: stdout });

try {
  const activeAdmins = await pool.query(
    "SELECT count(*)::integer AS count FROM admin_users WHERE role = 'admin' AND is_active"
  );
  if (activeAdmins.rows[0].count > 0) {
    throw new Error("Recovery is disabled while an active Admin exists.");
  }
  const email = normalizeEmail(
    await prompt.question("Admin email to recover: ")
  );
  const userResult = await pool.query(
    "SELECT id, username, role, is_active FROM admin_users WHERE email = $1",
    [email]
  );
  if (userResult.rowCount !== 1 || userResult.rows[0].role !== "admin") {
    throw new Error("An existing Admin account was not found.");
  }
  const confirmation = await prompt.question(
    "Reactivate and reset this Admin? Type RECOVER: "
  );
  if (confirmation !== "RECOVER") throw new Error("Recovery cancelled.");

  const service = createAdminUserService({
    pool,
    clientUrl: config.clientUrl,
    authConfig: config.auth,
  });
  if (!userResult.rows[0].is_active) {
    await service.setActive({
      userId: userResult.rows[0].id,
      isActive: true,
      actorUserId: null,
    });
  }
  const result = await service.generatePasswordLink({
    userId: userResult.rows[0].id,
    purpose: "reset",
    actorUserId: null,
  });
  stdout.write(`Admin username: ${userResult.rows[0].username}\n`);
  stdout.write("Admin recovered. Deliver this one-time reset link securely:\n");
  stdout.write(`${result.url}\n`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  prompt.close();
  await pool.end();
}
