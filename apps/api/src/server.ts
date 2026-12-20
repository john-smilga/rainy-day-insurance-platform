import { createApp } from "./app.js";
import { readDatabaseConfig } from "./database-config.js";
import { createDatabaseCheck, createPool, poolSettings } from "./database.js";
import { readEnvironmentName } from "./environment-name.js";
import { createOverview } from "./overview.js";
import { createShutdown } from "./shutdown.js";
import { configureTimeouts } from "./timeouts.js";

const port = Number(process.env.PORT ?? 4000);
const database = createPool(poolSettings(readDatabaseConfig(process.env)));
const app = createApp({
  checkDatabase: createDatabaseCheck((sql) => database.query(sql)),
  loadOverview: createOverview((sql) => database.query(sql)),
  environmentName: readEnvironmentName(process.env),
});

const server = app.listen(port, () => {
  // eslint-disable-next-line no-console -- shows in the logs that the API started
  console.log(`api listening on port ${port}`);
});
configureTimeouts(server);

const shutdown = createShutdown({ server, closeDatabase: () => database.end(), exit: (code) => process.exit(code) });

// ECS sends SIGTERM before it stops a container.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    // eslint-disable-next-line no-console -- shows in the logs why the API stopped
    console.log(`${signal} received, shutting down`);
    shutdown();
  });
}
