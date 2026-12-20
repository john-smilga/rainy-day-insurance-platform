/**
 * Counts tries per key in a fixed window, such as sign-ins per email. Kept in memory: a restart or a second container
 * starts again from zero, which is enough to slow down guessing. It keeps at most `maxKeys`, dropping the oldest
 * window first, so a flood of made-up emails cannot fill the memory.
 */
export function createAttemptLimiter({
  limit,
  windowMs,
  maxKeys = 10_000,
  now = Date.now,
}: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}) {
  // A Map keeps the order of insertion, and a new window is always inserted again, so the first key is the oldest.
  const windows = new Map<string, { startedAt: number; count: number }>();

  return {
    /** Counts one try, and says whether it is allowed. */
    take(key: string): boolean {
      const time = now();
      const window = windows.get(key);
      if (window !== undefined && time - window.startedAt < windowMs) {
        window.count += 1;
        return window.count <= limit;
      }
      windows.delete(key);
      windows.set(key, { startedAt: time, count: 1 });
      if (windows.size > maxKeys) {
        const oldest = windows.keys().next();
        if (!oldest.done) windows.delete(oldest.value);
      }
      return true;
    },
  };
}

export type AttemptLimiter = ReturnType<typeof createAttemptLimiter>;
