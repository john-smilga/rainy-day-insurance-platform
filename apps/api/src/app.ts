import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import { type AuthRoutes, noStore } from "./auth/routes.js";
import { type CheckDatabase, logError } from "./database.js";
import type { EnvironmentName } from "./environment-name.js";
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
}

export function createApp({ checkDatabase, loadOverview, environmentName, auth, organisations }: AppParts): Express {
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
      auth.withPerson(async (req, res, user) => {
        try {
          const { status, body } = await answerOrganisationOverview(user.email, req.params.organisationId, organisations.find, organisations.loadOverview);
          res.status(status).json(body);
        } catch (error) {
          logError(error);
          res.status(503).json({ status: "unavailable" });
        }
      }),
    );
  }

  app.get("/api/hello", (_req, res) => {
    res.json({ message: "Rainy Day Insurance Platform API" });
  });

  app.use(answerError);

  return app;
}
