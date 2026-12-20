import { inspect } from "node:util";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const withDatabase = (reachable: boolean) => createApp({ checkDatabase: async () => reachable });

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
    const staging = await request(createApp({ checkDatabase, environmentName: "staging" })).get(path);
    expect(staging.headers["x-environment"]).toBe("staging");
    const unnamed = await request(createApp({ checkDatabase })).get(path);
    expect(unnamed.headers["x-environment"]).toBeUndefined();
  });

  it("returns 404 for an unknown route", async () => {
    const res = await request(withDatabase(true)).get("/nope");
    expect(res.status).toBe(404);
  });

  it("keeps the body of a malformed request out of the logs", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = withDatabase(true);
    // Express logs no errors when its env is "test".
    app.set("env", "production");

    const res = await request(app)
      .post("/health")
      .set("Content-Type", "application/json")
      .send('{"note": made-up-text');
    // Express logs an error just after it has answered.
    await new Promise((resolve) => setImmediate(resolve));

    const output = inspect(logged.mock.calls, { depth: null });
    logged.mockRestore();
    expect(output).not.toContain("made-up-text");
    expect(res.status).toBe(404);
  });
});
