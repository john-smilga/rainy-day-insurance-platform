import { useEffect, useState } from "react";
import { onPageReturn } from "./page-return";
import { loadSession, type Session } from "./session";
import { createSessionLoader } from "./session-loader";

/** The session, asked for when the page opens and again whenever it is seen again. */
export function useSession(): Session | "loading" {
  const [session, setSession] = useState<Session | "loading">("loading");

  useEffect(() => {
    const loader = createSessionLoader(loadSession, setSession);
    loader.reload();
    const stopWatching = onPageReturn({ window, document }, () => loader.reload());
    return () => {
      stopWatching();
      loader.stop();
    };
  }, []);

  return session;
}
