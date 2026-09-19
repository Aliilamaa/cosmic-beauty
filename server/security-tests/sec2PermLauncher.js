/* SEC2-PERM stdin JSON / stdout JSON contract -- the Permissions-mode analog
 * of sec2AuthLauncher.js. No "recovery" mode exists here: Fresh/Recovery stay
 * fully separate authorizations that this launcher never invokes, per the
 * task's operational rule (no automatic Fresh/cleanup-rerun/retry after a
 * failed live run, and Permissions never triggers Fresh itself).
 *
 * readStandardInput is reused directly from sec2AuthLauncher.js: it has zero
 * dependency on anything C2B-specific (it just reads one newline-terminated
 * line of stdin), so re-implementing it here would be pure duplication.
 * createStageEmitter is NOT reused: it closes over sec2AuthLauncher.js's own
 * module-level C2B stage list, so this module defines its own tiny copy over
 * SEC2-PERM's own NODE_STAGES.
 */
import { readStandardInput } from "./sec2AuthLauncher.js";

const SEC2_PERM_AUTHORIZATION = "SEC2-PERM-AUTHORIZED";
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
  "SESSION_ESTABLISHMENT",
  "SCENARIO_EXECUTION",
  "POOL_DRAIN",
  "CLEANUP",
  "FRESH_VERIFICATION",
]);
const NODE_STAGE_SET = new Set(NODE_STAGES);
const loadLiveRunner = () => import("./sec2PermRunner.js");

const writeText = (write, text) =>
  new Promise((resolve, reject) => {
    try {
      write(text, (error) => (error ? reject(error) : resolve()));
    } catch (error) {
      reject(error);
    }
  });

export function createStageEmitter(write) {
  return (stage) => {
    if (!NODE_STAGE_SET.has(stage)) return Promise.resolve();
    return writeText(write, `SEC2_STAGE:${stage}\n`);
  };
}

export { readStandardInput };

export async function launchSec2Perm({
  mode = "offline",
  authorization,
  environment = process.env,
  readInput = readStandardInput,
  runOffline,
  runLive,
  emitStage = async () => {},
} = {}) {
  if (mode === "offline") {
    const operation = runOffline ?? (await loadLiveRunner()).runSec2PermOffline;
    return operation();
  }
  const runner = await loadLiveRunner();
  if (mode !== "live")
    return runner.createSanitizedAbortResult("AUTHORIZATION_REJECTED");
  if (authorization !== SEC2_PERM_AUTHORIZATION) {
    return runner.createSanitizedAbortResult("AUTHORIZATION_REJECTED");
  }
  if (
    environment.SEC2_PERM_LIVE_AUTHORIZED !== "1" ||
    environment.NODE_ENV === "production"
  ) {
    return runner.createSanitizedAbortResult("ENVIRONMENT_REJECTED");
  }
  try {
    await emitStage("NODE_INITIALIZATION");
    const input = JSON.parse(await readInput());
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("launcher input must be an object");
    const deadlineEpochMilliseconds = Number(
      environment.SEC2_PERM_DEADLINE_EPOCH_MILLISECONDS
    );
    if (!Number.isSafeInteger(deadlineEpochMilliseconds))
      throw new Error("launcher deadline is invalid");
    const operation = runLive ?? runner.runSec2PermLive;
    return await operation(
      {
        configText: input.configText,
        migratorPassword: input.migratorPassword,
        authorization,
        environment,
        mode: "SEC2-PERM",
        clock: () => new Date(),
        deadlineEpochMilliseconds,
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

async function runOfflineContract(caseName, authorization, writeStderr) {
  if (authorization !== "SEC2-PERM-OFFLINE-CONTRACT")
    throw new Error("offline contract authorization rejected");
  const emitStage = createStageEmitter(writeStderr);
  if (caseName === "crlf")
    await writeText(writeStderr, "SEC2_STAGE:NODE_INITIALIZATION\r\n");
  else if (caseName !== "missing-marker") {
    if (caseName === "unknown-stage")
      await writeText(writeStderr, "SEC2_STAGE:UNKNOWN_STAGE\n");
    await emitStage("NODE_INITIALIZATION");
  }
  if (caseName === "extra-stderr")
    await writeText(writeStderr, "offline contract diagnostic\n");
  await readStandardInput();
  if (caseName === "malformed-json")
    return { stdout: "not-json\n", exitCode: 0 };
  if (caseName === "truncated-json")
    return { stdout: '{"schemaVersion":', exitCode: 0 };
  if (caseName === "nonzero") return { stdout: "", exitCode: 7 };

  const runner = await loadLiveRunner();
  const result = runner.createSanitizedAbortResult();
  result.lifecycle.stageElapsedMs = 999999;
  if (caseName === "inconclusive") result.outcome = "INCONCLUSIVE";
  if (caseName === "pass" || caseName === "missing-marker") {
    result.outcome = "PASS";
    result.lifecycle.poolDrained = true;
    result.lifecycle.cleanup = {
      attempted: true,
      state: "COMMITTED",
      baselineRestored: true,
    };
    result.lifecycle.freshVerification = "PASS";
    result.lifecycle.lastStage = "FRESH_VERIFICATION";
    result.lifecycle.stageResult = "PASSED";
    result.errors.primary = null;
  }
  if (caseName === "malformed-lifecycle") delete result.lifecycle.cleanup;
  return { stdout: `${JSON.stringify(result)}\n`, exitCode: 0 };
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
  if (mode === "live") {
    process.stderr.write = () => true;
    console.error = () => {};
  }
  const finish = (result) => {
    process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
  };
  if (mode === "contract") {
    runOfflineContract(process.argv[4], authorization, originalStderrWrite)
      .then(({ stdout, exitCode }) => {
        if (!stdout) process.exit(exitCode);
        else process.stdout.write(stdout, () => process.exit(exitCode));
      })
      .catch(() => process.exit(8));
  } else {
    launchSec2Perm({ mode, authorization, emitStage })
      .then(finish)
      .catch(async () => {
        const { createSanitizedAbortResult } = await loadLiveRunner();
        finish(createSanitizedAbortResult("LAUNCHER_INPUT_INVALID"));
      });
  }
}
