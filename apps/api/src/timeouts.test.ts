import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { configureTimeouts, LOAD_BALANCER_IDLE_MS } from "./timeouts.js";

describe("configureTimeouts", () => {
  it("keeps idle connections open longer than the load balancer", () => {
    const server = createServer();
    configureTimeouts(server);
    expect(server.keepAliveTimeout).toBeGreaterThan(LOAD_BALANCER_IDLE_MS);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
  });
});
