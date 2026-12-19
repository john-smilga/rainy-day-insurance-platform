import { inspect } from "node:util";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

describe("api", () => {
  it("reports healthy", async () => {
    const res = await request(createApp()).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.service).toBe("api");
  });

  it("returns 404 for an unknown route", async () => {
    const res = await request(createApp()).get("/nope");
    expect(res.status).toBe(404);
  });

  it("keeps the body of a malformed request out of the logs", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp();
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
