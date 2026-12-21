import { AsyncLocalStorage } from "node:async_hooks";
import pino, { type DestinationStream, type Logger } from "pino";
import { readEnvironmentName } from "./environment-name.js";

const currentRequest = new AsyncLocalStorage<string>();

/** Every line that is written during `work`, also later on, carries the id of the request. */
export function duringRequest<T>(requestId: string, work: () => T): T {
  return currentRequest.run(requestId, work);
}

/** The id of the request this runs in, or nothing outside one. */
export function currentRequestId(): string | undefined {
  return currentRequest.getStore();
}

/** For work that only started in a request and no longer belongs to it, such as a connection that others use now. */
export function outsideRequest<T>(work: () => T): T {
  return currentRequest.exit(work);
}

/** Where the lines come from. Only an image has NODE_ENV=production, so a computer never looks like production. */
export function nameForLogs(env: NodeJS.ProcessEnv): string {
  return readEnvironmentName(env) ?? (env.NODE_ENV === "production" ? "production" : "local");
}

/** One line of JSON for each event. Never pass it an error: its text can hold the address of the database. */
export function createLogger(environment: string, destination: DestinationStream): Logger {
  return pino(
    {
      // Set here, because pino would otherwise add the private name of the host.
      base: { environment },
      messageKey: "message",
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (level) => ({ level }) },
      mixin: () => {
        const requestId = currentRequest.getStore();
        return requestId ? { requestId } : {};
      },
    },
    destination,
  );
}

export const log = createLogger(nameForLogs(process.env), { write: (line) => void process.stdout.write(line) });
