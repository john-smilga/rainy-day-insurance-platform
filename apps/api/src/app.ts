import express, { type Express } from "express";
import type { CheckDatabase } from "./database.js";
import type { EnvironmentName } from "./environment-name.js";

interface AppParts {
  checkDatabase: CheckDatabase;
  environmentName?: EnvironmentName | undefined;
}

export function createApp({ checkDatabase, environmentName }: AppParts): Express {
  const app = express();

  app.disable("x-powered-by");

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

  app.get("/api/hello", (_req, res) => {
    res.json({ message: "Rainy Day Insurance Platform API" });
  });

  return app;
}
