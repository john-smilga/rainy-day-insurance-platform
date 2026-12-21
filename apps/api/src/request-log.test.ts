import { once } from "node:events";
import { request as ask } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { log } from "./log.js";
import { answerError, requestLog } from "./request-log.js";

let lines: Record<string, unknown>[] = [];
beforeEach(() => {
  lines = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    lines.push(JSON.parse(String(line)));
    return true;
  });
});
afterEach(() => vi.restoreAllMocks());

/** An app like the real one, with routes that only exist here. */
function makeApp() {
  const app = express();
  app.use(requestLog);
  app.get("/health", (req, res) => void res.status(req.query.broken ? 503 : 200).end());
  app.get("/claims/:id", (_req, res) => {
    log.info("inside");
    res.json({});
  });
  app.get("/broken", () => Promise.reject(Object.assign(new Error("made-up-reason at private.example.com"), { code: "28P01" })));
  app.get("/api/v1/broken", () => Promise.reject(new Error("made-up-reason")));
  app.get("/half", (_req, res) => {
    res.write("half");
    throw new Error("made-up-reason");
  });
  app.get("/slow", () => undefined);
  app.use(answerError);
  return app;
}

test("writes one line with the pattern of the route, and nothing the visitor sent", async () => {
  const res = await request(makeApp()).get("/claims/made-up-id?name=made-up-name").set("X-Request-Id", "made-up-header").set("User-Agent", "made-up-browser");
  await vi.waitFor(() => expect(lines).toHaveLength(2));
  const requestId = res.headers["x-request-id"];
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(lines[0]).toMatchObject({ message: "inside", requestId });
  expect(lines[1]).toEqual({
    ...{ level: "info", time: expect.any(String), environment: "local", event: "request", message: "request" },
    ...{ requestId, method: "GET", route: "/claims/:id", status: 200, durationMs: expect.any(Number) },
  });
  expect(JSON.stringify(lines)).not.toContain("made-up");
});

test("an unknown address is not repeated", async () => {
  await request(makeApp()).get("/made-up-address");
  await vi.waitFor(() => expect(lines).toHaveLength(1));
  expect(lines[0]).toMatchObject({ level: "info", route: "unknown", status: 404 });
  expect(JSON.stringify(lines)).not.toContain("made-up");
});

test("the health check is silent while it works", async () => {
  await request(makeApp()).get("/health");
  await request(makeApp()).get("/health?broken=1");
  await vi.waitFor(() => expect(lines).toHaveLength(1));
  expect(lines[0]).toMatchObject({ level: "error", route: "/health", status: 503 });
});

test("an error gives a plain answer, and its line has the same id without the reason", async () => {
  const res = await request(makeApp()).get("/broken");
  expect([res.status, res.body]).toEqual([500, { status: "error" }]);
  await vi.waitFor(() => expect(lines).toHaveLength(2));
  const requestId = res.headers["x-request-id"];
  expect(lines[0]).toMatchObject({ level: "error", event: "request_error", code: "28P01", requestId });
  expect(lines[1]).toMatchObject({ level: "error", event: "request", route: "/broken", status: 500, requestId });
  expect(JSON.stringify(lines)).not.toMatch(/made-up-reason|private/);
});

test("an address that cannot be read is the visitor's mistake", async () => {
  const res = await request(makeApp()).get("/claims/%E0%A4%A");
  expect([res.status, res.body]).toEqual([400, { status: "error" }]);
  await vi.waitFor(() => expect(lines).toHaveLength(1));
  expect(lines[0]).toMatchObject({ level: "info", status: 400 });
});

test("an error in the middle of an answer ends the connection", async () => {
  await expect(request(makeApp()).get("/half")).rejects.toThrow();
  await vi.waitFor(() => expect(lines).toHaveLength(2));
  expect(lines[1]).toMatchObject({ event: "request", aborted: true });
});

test("a visitor who leaves early is logged once, as aborted", async () => {
  const server = makeApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  const visitor = ask({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", path: "/slow" });
  visitor.on("error", () => undefined);
  visitor.end();
  await once(server, "request");
  visitor.destroy();
  await vi.waitFor(() => expect(lines).toHaveLength(1));
  expect(lines[0]).toMatchObject({ route: "/slow", aborted: true });
  server.close();
});

test("answers an error of /api/v1 in the shape of its routes", async () => {
  const res = await request(makeApp()).get("/api/v1/broken");
  expect([res.status, res.headers["cache-control"], res.body]).toEqual([500, "no-store", { error: { code: "failed", message: expect.any(String) } }]);
});
