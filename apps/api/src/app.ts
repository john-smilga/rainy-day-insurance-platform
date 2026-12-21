import cookieParser from "cookie-parser";
import express, { type Express, type Response } from "express";
import { type AuthRoutes, noStore } from "./auth/routes.js";
import { type Answer, answerClaim, answerClaimList, answerFiling, type ClaimStore } from "./claims.js";
import { type CheckDatabase, logError } from "./database.js";
import type { EnvironmentName } from "./environment-name.js";
import { type ErrorAnswer, sendError } from "./errors.js";
import { answerOrganisationOverview, type FindOrganisation } from "./organisations.js";
import type { LoadOrganisationOverview, LoadOverview } from "./overview.js";
import { answerError, requestLog } from "./request-log.js";

interface AppParts {
  checkDatabase: CheckDatabase;
  loadOverview: LoadOverview;
  environmentName?: EnvironmentName | undefined;
  /** Without it, every /api/v1/auth and /api/v1/organisations address answers 404 and the web app shows no sign-in. */
  auth?: AuthRoutes | undefined;
  /** Which organisation a signed-in person belongs to, and what it holds. Needed with `auth`. */
  organisations?: { find: FindOrganisation; loadOverview: LoadOrganisationOverview } | undefined;
  /** The claims of the organisations. Needed with `auth` and `organisations`. */
  claims?: ClaimStore | undefined;
}

/** Sends what an answer function gave, or 503 when the database could not be asked. */
async function sendAnswer(res: Response, produce: () => Promise<Answer<unknown> | ErrorAnswer>): Promise<void> {
  try {
    const { status, body } = await produce();
    res.status(status).json(body);
  } catch (error) {
    logError(error);
    sendError(res, "unavailable");
  }
}

export function createApp({ checkDatabase, loadOverview, environmentName, auth, organisations, claims }: AppParts): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(requestLog);

  if (environmentName) {
    app.use((_req, res, next) => {
      res.set("X-Environment", environmentName);
      next();
    });
  }

  // Used by Docker, the load balancer and ECS to decide if this container is alive. It says nothing about
  // the database, because a new container would not bring that back.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "api", uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get("/api/health/database", async (_req, res) => {
    const reachable = await checkDatabase();
    res
      .status(reachable ? 200 : 503)
      .set("Cache-Control", "no-store")
      .json({ status: reachable ? "ok" : "unavailable" });
  });

  app.get("/api/overview", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      res.json(await loadOverview());
    } catch (error) {
      logError(error);
      res.status(503).json({ status: "unavailable" });
    }
  });

  // Only these routes read cookies, so the health checks and the overview never depend on the sign-in.
  if (auth) {
    app.use("/api/v1/auth", noStore, cookieParser());
    app.post("/api/v1/auth/sign-in", express.json({ limit: "2kb" }), auth.signIn);
    app.get("/api/v1/auth/me", auth.me);
    app.post("/api/v1/auth/refresh", auth.requireCsrf, auth.refresh);
    app.post("/api/v1/auth/sign-out", auth.requireCsrf, auth.signOut);
  }

  // The organisation comes only from the address, and must be the signed-in person's own.
  if (auth && organisations) {
    app.use("/api/v1/organisations", noStore, cookieParser());
    app.get(
      "/api/v1/organisations/:organisationId/overview",
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerOrganisationOverview(user.email, req.params.organisationId, organisations.find, organisations.loadOverview)),
      ),
    );
  }

  if (auth && organisations && claims) {
    const parts = { find: organisations.find, store: claims };
    app.get(
      "/api/v1/organisations/:organisationId/claims",
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerClaimList(user.email, req.params.organisationId, req.query, parts))),
    );
    app.get(
      "/api/v1/organisations/:organisationId/claims/:claimId",
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerClaim(user.email, req.params.organisationId, req.params.claimId, parts))),
    );
    app.post(
      "/api/v1/organisations/:organisationId/claims",
      auth.requireCsrf,
      express.json({ limit: "16kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerFiling(user.email, req.params.organisationId, req.body, parts))),
    );
  }

  // Every other address under /api/v1 answers in the same shape as its routes.
  app.use("/api/v1", (_req, res) => {
    res.set("Cache-Control", "no-store");
    sendError(res, "not_found");
  });

  app.get("/api/hello", (_req, res) => {
    res.json({ message: "Rainy Day Insurance Platform API" });
  });

  app.use(answerError);

  return app;
}
