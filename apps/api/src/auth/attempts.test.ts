import { describe, expect, it } from "vitest";
import { createAttemptLimiter } from "./attempts.js";

describe("createAttemptLimiter", () => {
  it("allows the limit within a window, each key on its own, and starts again after it", () => {
    let time = 0;
    const limiter = createAttemptLimiter({ limit: 2, windowMs: 1_000, now: () => time });
    expect([limiter.take("a"), limiter.take("a"), limiter.take("a"), limiter.take("b")]).toEqual([true, true, false, true]);
    time = 1_000;
    expect(limiter.take("a")).toBe(true);
  });

  it("keeps at most the given number of keys, dropping the oldest window", () => {
    let time = 0;
    const limiter = createAttemptLimiter({ limit: 1, windowMs: 1_000, maxKeys: 2, now: () => time });
    limiter.take("a");
    time = 1;
    limiter.take("b");
    time = 2;
    limiter.take("c");
    expect([limiter.take("b"), limiter.take("c"), limiter.take("a")]).toEqual([false, false, true]);
  });

  it("starts a window again when it is touched after it expired, as the newest", () => {
    let time = 0;
    const limiter = createAttemptLimiter({ limit: 1, windowMs: 10, maxKeys: 2, now: () => time });
    limiter.take("a");
    limiter.take("b");
    time = 20;
    expect(limiter.take("a")).toBe(true);
    limiter.take("c");
    expect([limiter.take("a"), limiter.take("b")]).toEqual([false, true]);
  });
});
