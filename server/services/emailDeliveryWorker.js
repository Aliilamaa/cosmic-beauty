const DEFAULT_POLL_MILLISECONDS = 30_000;

export function startEmailDeliveryWorker({
  emailDeliveryService,
  pollMilliseconds = DEFAULT_POLL_MILLISECONDS,
}) {
  let running = false;
  let stopped = false;
  let inFlight = null;

  async function poll() {
    // `stopped` closes the window where a tick queued just before shutdown would
    // start a fresh batch after scheduling was already cancelled.
    if (running || stopped) return;
    running = true;
    try {
      await emailDeliveryService.runBatch();
    } catch {
      console.error("Transactional email delivery worker failed");
    } finally {
      running = false;
      inFlight = null;
    }
  }

  function schedule() {
    if (stopped) return;
    inFlight = poll();
  }

  const timer = setInterval(schedule, pollMilliseconds);
  timer.unref();
  setImmediate(schedule);

  /* Still a plain function, so callers that ignore the return value are unchanged --
     but it now resolves once any batch already in flight has settled, which is what
     lets shutdown wait for a provider send rather than cutting the pool out from
     under it. */
  return () => {
    stopped = true;
    clearInterval(timer);
    return inFlight ?? Promise.resolve();
  };
}
