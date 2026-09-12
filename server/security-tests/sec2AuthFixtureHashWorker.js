import { parentPort } from "node:worker_threads";

import bcrypt from "bcryptjs";

if (!parentPort) throw new Error("Fixture hash worker requires a parent port");

parentPort.on("message", async (message) => {
  if (
    message?.type !== "HASH" ||
    typeof message.password !== "string" ||
    !Number.isInteger(message.cost)
  ) {
    parentPort.postMessage({ type: "HASH_FAILED" });
    return;
  }
  try {
    const hash = await bcrypt.hash(message.password, message.cost);
    parentPort.postMessage({ type: "HASH_RESULT", hash });
  } catch {
    parentPort.postMessage({ type: "HASH_FAILED" });
  }
});
