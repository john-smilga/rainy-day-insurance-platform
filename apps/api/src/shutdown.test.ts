import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShutdown } from "./shutdown.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function parts(closeDatabase: () => Promise<void>) {
  const steps: string[] = [];
  let finishRequests = () => {};
  const shutdown = createShutdown({
    server: {
      close(done) {
        finishRequests = () => done?.();
        return this as never;
      },
    },
    closeDatabase: () => {
      steps.push("database");
      return closeDatabase();
    },
    exit: (code) => void steps.push(`exit ${code}`),
  });
  return { steps, shutdown, finishRequests: () => finishRequests() };
}

describe("shutdown", () => {
  it("waits for open requests before it closes the database and exits", async () => {
    const { steps, shutdown, finishRequests } = parts(async () => {});
    shutdown();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(steps).toEqual([]);
    finishRequests();
    await vi.advanceTimersByTimeAsync(0);
    expect(steps).toEqual(["database", "exit 0"]);
  });

  it("reports a database that does not close", async () => {
    const { steps, shutdown, finishRequests } = parts(() => Promise.reject(new Error("made-up")));
    shutdown();
    finishRequests();
    await vi.advanceTimersByTimeAsync(0);
    expect(steps).toEqual(["database", "exit 1"]);
  });

  it("gives up after ten seconds", async () => {
    const { steps, shutdown } = parts(async () => {});
    shutdown();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(steps).toEqual(["exit 1"]);
  });
});
