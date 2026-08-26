const DEFAULT_POLL_MILLISECONDS = 30_000;

export function startEmailDeliveryWorker({
  emailDeliveryService,
  pollMilliseconds = DEFAULT_POLL_MILLISECONDS,
}) {
  let running = false;

  async function poll() {
    if (running) return;
    running = true;
    try {
      await emailDeliveryService.runBatch();
    } catch {
      console.error("Transactional email delivery worker failed");
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => void poll(), pollMilliseconds);
  timer.unref();
  setImmediate(() => void poll());
  return () => clearInterval(timer);
}
