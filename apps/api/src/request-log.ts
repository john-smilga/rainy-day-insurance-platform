import { randomUUID } from "node:crypto";
import type { ErrorRequestHandler, Request, RequestHandler } from "express";
import { errorCode } from "./database.js";
import { sendError } from "./errors.js";
import { duringRequest, log } from "./log.js";

/** The pattern of the route, such as /api/claims/:id. The address itself can hold private values. */
function routeOf(req: Request): string {
  const route: unknown = req.route;
  const path = typeof route === "object" && route !== null && "path" in route ? route.path : undefined;
  return typeof path === "string" ? path : "unknown";
}

/** Gives every request an id and writes one line when it ends. The id goes back too, so a line can be found by it. */
export const requestLog: RequestHandler = (req, res, next) => {
  const requestId = randomUUID();
  const startedAt = performance.now();
  res.set("X-Request-Id", requestId);

  // Comes once for every answer, also when the visitor leaves before it is finished.
  res.once("close", () => {
    const route = routeOf(req);
    const status = res.statusCode;
    const aborted = !res.writableFinished;
    // The load balancer and ECS ask every few seconds.
    if (route === "/health" && status < 400 && !aborted) return;
    const line = {
      event: "request",
      method: req.method,
      route,
      status,
      durationMs: Math.round(performance.now() - startedAt),
      ...(aborted ? { aborted } : {}),
    };
    duringRequest(requestId, () => log[status >= 500 ? "error" : "info"](line, "request"));
  });

  duringRequest(requestId, next);
};

/** Express gives some errors a status, such as 400 for an address it cannot read. */
function statusOf(error: unknown): number {
  const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
  return typeof status === "number" && status >= 400 && status < 500 ? status : 500;
}

/** The last stop for an error. The visitor learns nothing about it, and the log gets its code. */
export const answerError: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  const status = statusOf(error);
  if (status === 500) log.error({ event: "request_error", code: errorCode(error) }, "request failed");
  if (res.headersSent) {
    // Too late for another answer, so the visitor should at least see that this one is not complete.
    res.destroy();
    return;
  }
  res.status(status).set("Cache-Control", "no-store");
  // The routes of /api/v1 answer every error in one shape. The older routes keep theirs.
  if (req.path.startsWith("/api/v1/")) sendError(res, status === 500 ? "failed" : "bad_request", { status });
  else res.json({ status: "error" });
};
