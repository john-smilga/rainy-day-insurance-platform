import type { Session } from "./session";

/**
 * Asks for the session again and again, showing only the newest answer. Each new question shows "loading" first, so
 * the name and the sign-out of an account that may have changed meanwhile are hidden until the answer comes.
 */
export function createSessionLoader(load: (signal: AbortSignal) => Promise<Session>, show: (session: Session | "loading") => void) {
  let controller = new AbortController();
  return {
    reload(): void {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      show("loading");
      void load(signal).then((answer) => {
        if (!signal.aborted) show(answer);
      });
    },
    stop(): void {
      controller.abort();
    },
  };
}
