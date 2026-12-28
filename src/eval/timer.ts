const TICK_MS = 1000;
/** A longer gap between two ticks means that the computer slept. */
const LONGEST_GAP_MS = 5000;

/** Measures time without the computer's sleep. Returns a function that stops and gives the result. */
export function startAwakeTimer(): () => number {
  let awakeMs = 0;
  let last = Date.now();
  const tick = () => {
    const now = Date.now();
    awakeMs += Math.max(0, Math.min(now - last, LONGEST_GAP_MS));
    last = now;
  };
  const interval = setInterval(tick, TICK_MS);
  return () => {
    clearInterval(interval);
    tick();
    return awakeMs;
  };
}
