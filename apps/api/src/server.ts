import { createApp } from "./app.js";
import { authRoutesFor } from "./auth/routes.js";
import { readAuthMode } from "./auth/settings.js";
import { createClaimStore } from "./claims.js";
import { readDatabaseConfig } from "./database-config.js";
import { createDatabaseCheck, createPool, poolSettings } from "./database.js";
import { readEnvironmentName } from "./environment-name.js";
import { log } from "./log.js";
import { createOrganisationLookup } from "./organisations.js";
import { createOrganisationOverview, createOverview } from "./overview.js";
import { createShutdown } from "./shutdown.js";
import { configureTimeouts } from "./timeouts.js";

const port = Number(process.env.PORT ?? 4000);
const authMode = readAuthMode(process.env);
const database = createPool(poolSettings(readDatabaseConfig(process.env)));
const query = (sql: string, values?: unknown[]) => database.query(sql, values);
const findOrganisation = createOrganisationLookup(query);
const app = createApp({
  checkDatabase: createDatabaseCheck((sql) => database.query(sql)),
  loadOverview: createOverview(query),
  environmentName: readEnvironmentName(process.env),
  auth: authRoutesFor(authMode, process.env, findOrganisation),
  organisations: { find: findOrganisation, loadOverview: createOrganisationOverview(query) },
  claims: createClaimStore(query),
});

const server = app.listen(port, () => {
  log.info({ event: "started", port, signIn: authMode.kind }, "api listening");
});
configureTimeouts(server);

const shutdown = createShutdown({ server, closeDatabase: () => database.end(), exit: (code) => process.exit(code) });

// ECS sends SIGTERM before it stops a container.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    log.info({ event: "stopping", signal }, "shutting down");
    shutdown();
  });
}
