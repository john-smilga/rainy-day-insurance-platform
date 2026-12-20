import type { Server } from "node:http";

interface ShutdownParts {
  server: Pick<Server, "close">;
  closeDatabase: () => Promise<void>;
  exit: (code: number) => void;
}

const DEADLINE_MS = 10_000;

/** Finishes open requests, then closes the database connections, then exits. Gives up after ten seconds. */
export function createShutdown({ server, closeDatabase, exit }: ShutdownParts): () => void {
  return () => {
    setTimeout(() => exit(1), DEADLINE_MS).unref();
    server.close(() => {
      closeDatabase().then(
        () => exit(0),
        () => exit(1),
      );
    });
  };
}
