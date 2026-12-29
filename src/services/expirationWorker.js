export function createExpirationWorker({
  bookingService,
  intervalMs = 15_000,
  onError = (error) => console.error('[expiration-worker]', error),
} = {}) {
  if (!bookingService || typeof bookingService.expirePendingBookings !== 'function') {
    throw new TypeError('createExpirationWorker requires a bookingService with expirePendingBookings()');
  }

  let timer = null;
  let running = false;

  async function runOnce(overrideNow) {
    if (running) return { expiredCount: 0, promoted: [], skipped: true };
    running = true;
    try {
      return await bookingService.expirePendingBookings(overrideNow);
    } finally {
      running = false;
    }
  }

  return {
    runOnce,

    isRunning() {
      return timer !== null;
    },

    start() {
      if (timer !== null) return;
      timer = setInterval(() => {
        runOnce().catch(onError);
      }, intervalMs);
      timer.unref?.();
    },

    stop() {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
