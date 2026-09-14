/* Process lifecycle: bind, prove readiness, admit work, and stop again within a
 * bounded budget.
 *
 * Kept out of server.js so it can be driven by tests without booting a real server:
 * server.js builds the object graph, this owns what happens to it.
 *
 * The deadlines are constants rather than environment variables on purpose. They are
 * safety ceilings coupled to the systemd unit -- the shutdown budget must stay under
 * TimeoutStopSec -- not tuning knobs, and a configurable 120s shutdown would produce
 * exactly the SIGKILL-mid-teardown this file exists to prevent. Tests override them
 * through parameters, which adds no environment surface.
 */

import { createDeadline } from "./services/deploymentReadinessService.js";

export const STARTUP_DEADLINE_MILLISECONDS = 60_000;
export const SHUTDOWN_DEADLINE_MILLISECONDS = 30_000;
const SETTLEMENT_PHASE_MILLISECONDS = 20_000;
const DATABASE_TEARDOWN_MILLISECONDS = 5_000;
const FATAL_TEARDOWN_MILLISECONDS = 5_000;

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/* Bounds one phase by whatever is left of the shared budget, never by a fresh
   allowance of its own. Returns whether the phase actually completed, because
   "finished" and "ran out of time" must lead to different exit codes. */
async function withinBudget(promise, milliseconds) {
  if (milliseconds <= 0) return false;
  let timer;
  const expiry = new Promise((resolve) => {
    timer = setTimeout(() => resolve(Symbol.for("expired")), milliseconds);
    timer.unref?.();
  });
  try {
    const outcome = await Promise.race([
      promise.then(() => true).catch(() => false),
      expiry,
    ]);
    return outcome === true;
  } finally {
    clearTimeout(timer);
  }
}

export async function startRuntime({
  config,
  pool,
  app,
  server,
  realtimeServer,
  readinessService,
  storageClient = null,
  startMaintenance,
  startEmailWorker,
  startupDeadlineMilliseconds = STARTUP_DEADLINE_MILLISECONDS,
  shutdownDeadlineMilliseconds = SHUTDOWN_DEADLINE_MILLISECONDS,
  logger = console,
  exitProcess = (code) => process.exit(code),
  installSignalHandlers = true,
}) {
  const readiness = app.locals.readiness;
  let stopMaintenance = null;
  let stopEmailWorker = null;

  let phase = "starting";
  let forced = false;
  let shutdownPromise = null;

  async function teardown({ budgetMilliseconds, graceful }) {
    const deadlineAt = Date.now() + budgetMilliseconds;
    const remaining = () => (forced ? 0 : Math.max(0, deadlineAt - Date.now()));
    let clean = true;

    // Admission is withdrawn before anything is torn down, so nothing new enters
    // while the parts it would need are being stopped.
    readiness.ready = false;
    readiness.shuttingDown = true;

    realtimeServer?.stopAccepting?.();
    const workerSettlements = [];
    if (stopMaintenance) workerSettlements.push(stopMaintenance());
    if (stopEmailWorker) workerSettlements.push(stopEmailWorker());

    const httpClosed = new Promise((resolve) => server.close(() => resolve()));
    // Without this, server.close() waits on every keep-alive socket and its callback
    // may never fire at all.
    server.closeIdleConnections?.();

    const settlementBudget = Math.min(
      remaining(),
      SETTLEMENT_PHASE_MILLISECONDS
    );
    const settled = await withinBudget(
      Promise.all([
        ...workerSettlements,
        realtimeServer?.close?.({ drainMilliseconds: settlementBudget }) ??
          Promise.resolve(),
        httpClosed,
      ]),
      graceful ? settlementBudget : 0
    );
    if (!settled) clean = false;

    // Whatever refused to drain is cut off rather than allowed to hold the process.
    server.closeAllConnections?.();
    if (!settled) await withinBudget(httpClosed, Math.min(remaining(), 1_000));

    /* The pool closes only now: the maintenance sweep holds an open transaction and
       the realtime heartbeat queries sessions, so ending it earlier would pull the
       connection out from under work that is still settling. */
    const databaseClosed = await withinBudget(
      pool.end(),
      Math.min(remaining(), DATABASE_TEARDOWN_MILLISECONDS)
    );
    if (!databaseClosed) clean = false;

    try {
      // Holds a keep-alive agent with pooled sockets and was never torn down before.
      storageClient?.destroy?.();
    } catch {
      clean = false;
    }

    return clean;
  }

  async function shutdown(signal) {
    if (shutdownPromise) return shutdownPromise;
    phase = "stopping";
    logger.log(`${signal} received. Shutting down Cosmic Beauty server.`);
    shutdownPromise = (async () => {
      const clean = await teardown({
        budgetMilliseconds: shutdownDeadlineMilliseconds,
        graceful: true,
      });
      if (!clean) {
        logger.error("Shutdown could not be proven clean.");
      }
      return exitProcess(clean && !forced ? 0 : 1);
    })();
    return shutdownPromise;
  }

  function onSignal(signal) {
    if (!shutdownPromise) return void shutdown(signal);
    if (!forced) {
      /* A second signal is an operator or systemd saying "stop waiting". Honouring
         it as an explicitly unclean stop is more truthful than ignoring it, and the
         non-zero exit records that graceful settlement was never proven. Shutdown is
         not re-entered: the budget simply collapses to zero. */
      forced = true;
      logger.error(`${signal} received during shutdown. Forcing exit.`);
      server.closeAllConnections?.();
    }
    // Third and later signals: forced exit is already under way.
  }

  async function onFatal(kind, error) {
    logger.error(`Fatal ${kind}:`, error?.stack ?? error);
    // Process state is not trusted after this; normal operation is never resumed.
    readiness.ready = false;
    if (!shutdownPromise) {
      shutdownPromise = (async () => {
        await teardown({
          budgetMilliseconds: FATAL_TEARDOWN_MILLISECONDS,
          graceful: false,
        });
        return exitProcess(1);
      })();
    }
    return shutdownPromise;
  }

  const signalHandlers = new Map();
  const fatalHandlers = new Map();
  if (installSignalHandlers) {
    for (const signal of SHUTDOWN_SIGNALS) {
      const handler = () => onSignal(signal);
      signalHandlers.set(signal, handler);
      // `on`, not `once`: a second signal must be observed, not dropped.
      process.on(signal, handler);
    }
    const uncaught = (error) => void onFatal("uncaughtException", error);
    const unhandled = (reason) => void onFatal("unhandledRejection", reason);
    fatalHandlers.set("uncaughtException", uncaught);
    fatalHandlers.set("unhandledRejection", unhandled);
    process.on("uncaughtException", uncaught);
    process.on("unhandledRejection", unhandled);
  }

  function removeHandlers() {
    for (const [signal, handler] of signalHandlers) {
      process.off(signal, handler);
    }
    for (const [event, handler] of fatalHandlers) {
      process.off(event, handler);
    }
  }

  server.on("error", (error) => {
    logger.error("HTTP server error:", error.message);
    void onFatal("serverError", error);
  });

  /* Bind before the checks run. A closed port can only produce a connection refusal,
     so /api/ready could never answer the 503 its contract promises -- and an operator
     could not tell "starting" from "crashed". The admission gate keeps business
     routes at 503 throughout. */
  try {
    await listen(server, config.port, config.bindHost);
  } catch (error) {
    logger.error("Failed to bind:", error.message);
    await teardown({
      budgetMilliseconds: FATAL_TEARDOWN_MILLISECONDS,
      graceful: false,
    });
    removeHandlers();
    return exitProcess(1);
  }
  logger.log(
    `Cosmic Beauty server listening on http://${config.bindHost}:${config.port}`
  );

  const deadline = createDeadline(startupDeadlineMilliseconds);
  try {
    await Promise.race([readinessService.verify(deadline), deadline.expired]);

    /* Workers are started only now. Both factories schedule their first run with
       setImmediate at construction, so "constructed" and "started" are one event --
       the guarantee that no sweep, outbox poll or object delete precedes the checks
       comes from not calling them until this point. */
    stopMaintenance = startMaintenance();
    stopEmailWorker = startEmailWorker();

    // Last statement: any throw above, including from the worker factories, means
    // this is never reached.
    readiness.ready = true;
  } catch (error) {
    phase = "failed";
    logger.error(
      "Startup readiness failed:",
      error?.reason ?? error?.message ?? error
    );
    await teardown({
      budgetMilliseconds: FATAL_TEARDOWN_MILLISECONDS,
      graceful: false,
    });
    removeHandlers();
    return exitProcess(1);
  } finally {
    deadline.dispose();
  }

  phase = "ready";
  return {
    shutdown,
    removeHandlers,
    get phase() {
      return phase;
    },
  };
}
