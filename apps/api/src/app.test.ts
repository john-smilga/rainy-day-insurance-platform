import { inspect } from "node:util";
import request from "supertest";
import express from "express";
import { describe, expect, it, vi } from "vitest";
import { createApp, jsonOrNoBody, noBody } from "./app.js";

const empty = { companies: [], latestClaims: [] };
const loadOverview = async () => empty;
const withDatabase = (reachable: boolean) => createApp({ checkDatabase: async () => reachable, loadOverview });

describe("api", () => {
  it("reports healthy, also without a database", async () => {
    const res = await request(withDatabase(false)).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.service).toBe("api");
  });

  it.each([
    [true, 200, { status: "ok" }],
    [false, 503, { status: "unavailable" }],
  ])("says whether the database answers: %s", async (reachable, status, body) => {
    const res = await request(withDatabase(reachable)).get("/api/health/database");
    expect(res.status).toBe(status);
    expect(res.body).toEqual(body);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it.each([
    ["/health", true],
    ["/health", false],
    ["/api/health/database", true],
    ["/api/health/database", false],
  ])("names staging at %s, and no environment without a name (database: %s)", async (path, reachable) => {
    const checkDatabase = async () => reachable;
    const staging = await request(createApp({ checkDatabase, loadOverview, environmentName: "staging" })).get(path);
    expect(staging.headers["x-environment"]).toBe("staging");
    const unnamed = await request(createApp({ checkDatabase, loadOverview })).get(path);
    expect(unnamed.headers["x-environment"]).toBeUndefined();
  });

  it("gives the overview, or says that it is unavailable without the reason", async () => {
    const good = await request(withDatabase(true)).get("/api/overview");
    expect([good.status, good.body, good.headers["cache-control"]]).toEqual([200, empty, "no-store"]);
    const logged = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const failing = createApp({ checkDatabase: async () => true, loadOverview: () => Promise.reject(new Error("made-up-reason")) });
    const bad = await request(failing).get("/api/overview");
    expect([bad.status, bad.body]).toEqual([503, { status: "unavailable" }]);
    const output = inspect(logged.mock.calls, { depth: null });
    logged.mockRestore();
    expect(output).toContain("database_error");
    expect(output).not.toContain("made-up-reason");
  });

  it("logs a request with the id of its answer", async () => {
    const logged = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const res = await request(withDatabase(false)).get("/api/health/database");
    await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(1));
    const line: unknown = JSON.parse(String(logged.mock.calls[0]?.[0]));
    logged.mockRestore();
    expect(line).toMatchObject({ event: "request", route: "/api/health/database", status: 503, requestId: res.headers["x-request-id"] });
  });

  it("returns 404 for an unknown route", async () => {
    const res = await request(withDatabase(true)).get("/nope");
    expect(res.status).toBe(404);
  });

  it("keeps the body of a malformed request out of the logs", async () => {
    const logged = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const byExpress = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = withDatabase(true);
    // Express logs no errors when its env is "test".
    app.set("env", "production");

    const res = await request(app)
      .post("/health")
      .set("Content-Type", "application/json")
      .send('{"note": made-up-text');
    // Express logs an error just after it has answered.
    await new Promise((resolve) => setImmediate(resolve));

    const output = inspect([logged.mock.calls, byExpress.mock.calls], { depth: null });
    logged.mockRestore();
    byExpress.mockRestore();
    expect(output).not.toContain("made-up-text");
    expect(res.status).toBe(404);
  });
});

describe("noBody", () => {
  const app = express();
  app.delete("/made-up", jsonOrNoBody, noBody, (_req, res) => {
    res.json({ removed: true });
  });

  it("lets a request without a body through", async () => {
    const res = await request(app).delete("/made-up");
    expect([res.status, res.body]).toEqual([200, { removed: true }]);
  });

  it.each([[{ linkId: 6 }], [{}], [[]]])("refuses the JSON body %j with 400", async (body) => {
    const res = await request(app).delete("/made-up").send(body);
    expect([res.status, res.body]).toEqual([400, { error: { code: "bad_request", message: "This request takes no body." } }]);
  });

  it("leaves a body of another type to jsonOrNoBody, which answers 415", async () => {
    const res = await request(app).delete("/made-up").type("form").send("linkId=6");
    expect(res.status).toBe(415);
  });
});
