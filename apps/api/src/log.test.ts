import { expect, test } from "vitest";
import { createLogger, currentRequestId, duringRequest, nameForLogs } from "./log.js";

function collect(environment = "staging") {
  const lines: Record<string, unknown>[] = [];
  return { lines, log: createLogger(environment, { write: (line) => void lines.push(JSON.parse(line)) }) };
}

test("a line has exactly these parts, and no host name", () => {
  const { lines, log } = collect();
  log.info({ event: "made_up" }, "a message");
  expect(lines).toEqual([{ level: "info", time: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), environment: "staging", event: "made_up", message: "a message" }]);
});

test("lines of two requests at the same time keep their own id", async () => {
  const { lines, log } = collect();
  const work = (name: string, ms: number) => async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    log.info({ name }, "done");
  };
  await Promise.all([duringRequest("first", work("a", 10)), duringRequest("second", work("b", 1))]);
  log.info({ name: "c" }, "outside");
  expect(lines.map(({ name, requestId }) => [name, requestId])).toEqual([["b", "second"], ["a", "first"], ["c", undefined]]);
});

test("only the image on AWS calls itself production", () => {
  expect(nameForLogs({})).toBe("local");
  expect(nameForLogs({ NODE_ENV: "production" })).toBe("production");
  expect(nameForLogs({ NODE_ENV: "production", ENVIRONMENT_NAME: "pr-25" })).toBe("pr-25");
});

test("the id of the request is known inside it, also after waiting, and nothing outside", async () => {
  expect(currentRequestId()).toBeUndefined();
  const inside = await duringRequest("made-up-request", async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return currentRequestId();
  });
  expect(inside).toBe("made-up-request");
  expect(currentRequestId()).toBeUndefined();
});
