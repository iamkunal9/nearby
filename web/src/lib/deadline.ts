const TICK_MS = 1000;
/** The most a single tick may count for, however late it arrives. */
const MAX_TICK_MS = 5000;

/**
 * Calls onTick about once a second with the time that passed while this page
 * was actually running. After device sleep or background throttling one late
 * tick stands for minutes, during which nobody could have made progress, so
 * only a few seconds of it are counted.
 */
export function startAwakeTicker(onTick: (elapsedMs: number) => void): () => void {
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const elapsed = Math.min(Math.max(now - last, 0), MAX_TICK_MS);
    last = now;
    onTick(elapsed);
  }, TICK_MS);
  return () => clearInterval(timer);
}

/** A timeout measured in awake time. Returns a cancel function. */
export function startDeadline(ms: number, onExpire: () => void): () => void {
  let remaining = ms;
  const stop = startAwakeTicker((elapsed) => {
    remaining -= elapsed;
    if (remaining > 0) return;
    stop();
    onExpire();
  });
  return stop;
}
