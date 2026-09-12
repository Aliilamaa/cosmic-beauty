import {
  createRecoveryResult,
  runSec2BaselineRecovery,
  SEC2_RECOVERY_AUTHORIZATION,
} from "./sec2AuthBaselineRecovery.js";

const SEC2_AUTHORIZATION = "SEC2-C2B-AUTHORIZED";
const NODE_STAGES = Object.freeze([
  "NODE_INITIALIZATION",
  "APP_CONNECTION",
  "APP_IDENTITY",
  "MIGRATOR_CONNECTION",
  "MIGRATOR_BOOTSTRAP",
  "BASELINE_CONNECTION",
  "BASELINE_CAPTURE",
  "FIXTURE_CONNECTION",
  "FIXTURE_CREATION",
  "APPLICATION_POOL_START",
  "SCENARIO_EXECUTION",
  "POOL_DRAIN",
  "CLEANUP",
  "FRESH_VERIFICATION",
]);
const NODE_STAGE_SET = new Set(NODE_STAGES);
const loadLiveRunner = () => import("./sec2AuthRunner.js");

export function createStageEmitter(write) {
  return (stage) => {
    if (!NODE_STAGE_SET.has(stage)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      try {
        write(`SEC2_STAGE:${stage}\n`, (error) =>
          error ? reject(error) : resolve()
        );
      } catch (error) {
        reject(error);
      }
    });
  };
}

export function readStandardInput(input = process.stdin) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;

    const cleanup = () => {
      input.removeListener("data", onData);
      input.removeListener("end", rejectInvalid);
      input.removeListener("error", rejectInvalid);
      input.pause?.();
      chunks.length = 0;
    };
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const rejectInvalid = () =>
      settle(reject, new Error("Launcher input was invalid"));
    const onData = (chunk) => {
      if (settled) return;
      try {
        const bytes = Buffer.from(chunk);
        const lineFeedIndex = bytes.indexOf(0x0a);
        if (lineFeedIndex < 0) {
          chunks.push(bytes);
          return;
        }
        if (lineFeedIndex > 0) chunks.push(bytes.subarray(0, lineFeedIndex));
        let record = Buffer.concat(chunks);
        if (record.at(-1) === 0x0d) record = record.subarray(0, -1);
        const text = record.toString("utf8");
        if (!text) rejectInvalid();
        else settle(resolve, text);
      } catch {
        rejectInvalid();
      }
    };

    try {
      input.pause?.();
      input.once("end", rejectInvalid);
      input.once("error", rejectInvalid);
      input.on("data", onData);
      if (input.readableEnded) rejectInvalid();
      else input.resume?.();
    } catch {
      rejectInvalid();
    }
  });
}

export async function launchSec2Auth({
  mode = "offline",
  authorization,
  environment = process.env,
  readInput = readStandardInput,
  runOffline,
  runLive,
  runRecovery = runSec2BaselineRecovery,
  emitStage = async () => {},
} = {}) {
  if (mode === "offline") {
    const operation = runOffline ?? (await loadLiveRunner()).runSec2AuthOffline;
    return operation();
  }
  if (mode === "recovery") {
    if (authorization !== SEC2_RECOVERY_AUTHORIZATION)
      return createRecoveryResult("ABORT", "RECOVERY_AUTHORIZATION_REJECTED");
    try {
      const input = JSON.parse(await readInput());
      return await runRecovery(
        { authorization, environment, ...input },
        { emitStage }
      );
    } catch {
      return createRecoveryResult("ABORT", "RECOVERY_INPUT_INVALID");
    }
  }
  const runner = await loadLiveRunner();
  if (mode !== "live")
    return runner.createSanitizedAbortResult("AUTHORIZATION_REJECTED");
  if (authorization !== SEC2_AUTHORIZATION) {
    return runner.createSanitizedAbortResult("AUTHORIZATION_REJECTED");
  }
  if (
    environment.SEC2_LIVE_AUTHORIZED !== "1" ||
    environment.NODE_ENV === "production"
  ) {
    return runner.createSanitizedAbortResult("ENVIRONMENT_REJECTED");
  }
  try {
    const input = JSON.parse(await readInput());
    const operation = runLive ?? runner.runSec2AuthLive;
    return await operation(
      {
        authorization,
        environment,
        clock: () => new Date(),
        ...input,
      },
      { emitStage }
    );
  } catch (error) {
    const result = runner.createSanitizedAbortResult("LAUNCHER_INPUT_INVALID");
    result.errors.primary = runner.sanitizeFailure(
      error,
      "LAUNCHER_INPUT_INVALID"
    );
    return result;
  }
}

const isMain =
  process.argv[1] &&
  new URL(import.meta.url).pathname.replace(/^\/[A-Za-z]:/u, (value) =>
    value.slice(1)
  ) === process.argv[1].replaceAll("\\", "/");
if (isMain) {
  const mode = process.argv[2]?.toLowerCase() ?? "offline";
  const authorization = process.argv[3];
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  const emitStage = createStageEmitter(originalStderrWrite);
  if (mode === "live" || mode === "recovery") {
    process.stderr.write = () => true;
    console.error = () => {};
  }
  const finish = (result) => {
    process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
  };
  launchSec2Auth({ mode, authorization, emitStage })
    .then(finish)
    .catch(async () => {
      if (mode === "recovery") {
        finish(createRecoveryResult("ABORT", "RECOVERY_INPUT_INVALID"));
        return;
      }
      const { createSanitizedAbortResult } = await loadLiveRunner();
      finish(createSanitizedAbortResult("LAUNCHER_INPUT_INVALID"));
    });
}
