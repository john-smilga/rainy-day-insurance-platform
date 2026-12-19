import { createApp } from "./app.js";
import { configureTimeouts } from "./timeouts.js";

const port = Number(process.env.PORT ?? 4000);
const app = createApp();

const server = app.listen(port, () => {
  console.log(`api listening on port ${port}`);
});
configureTimeouts(server);

// ECS sends SIGTERM before it stops a container. Finish open requests, then exit.
function shutdown(signal: string): void {
  console.log(`${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
