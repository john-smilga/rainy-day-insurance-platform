import type { Server } from "node:http";

/** How long the load balancer keeps an idle connection open. */
export const LOAD_BALANCER_IDLE_MS = 60_000;

/**
 * Keeps idle connections open longer than the load balancer does. Otherwise it can send a request
 * on a connection that Node has just closed, and the visitor gets a 502.
 */
export function configureTimeouts(server: Pick<Server, "keepAliveTimeout" | "headersTimeout">): void {
  server.keepAliveTimeout = LOAD_BALANCER_IDLE_MS + 5_000;
  server.headersTimeout = LOAD_BALANCER_IDLE_MS + 6_000;
}
