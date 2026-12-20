import { describe, expect, it } from "vitest";
import type { Session } from "./session";
import { createSessionLoader } from "./session-loader";

/** A question for the session whose answer comes only when the test gives it. */
function slowAnswers() {
  const pending: { answer: (session: Session) => void; signal: AbortSignal }[] = [];
  const load = (signal: AbortSignal) => new Promise<Session>((answer) => pending.push({ answer, signal }));
  return { load, pending };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const jordan: Session = { kind: "signed-in", name: "Jordan Example" };
const riley: Session = { kind: "signed-in", name: "Riley Example" };

describe("createSessionLoader", () => {
  it("hides the old account while it asks again", async () => {
    const { load, pending } = slowAnswers();
    const shown: (Session | "loading")[] = [];
    const loader = createSessionLoader(load, (session) => shown.push(session));
    loader.reload();
    pending[0]?.answer(jordan);
    await settle();
    loader.reload();
    expect(shown).toEqual(["loading", jordan, "loading"]);
  });

  it("shows the new account when the answer about the old one comes late", async () => {
    const { load, pending } = slowAnswers();
    const shown: (Session | "loading")[] = [];
    const loader = createSessionLoader(load, (session) => shown.push(session));
    loader.reload();
    // Another tab signs in as someone else, and this page is seen again before the first answer has come.
    loader.reload();
    pending[1]?.answer(riley);
    await settle();
    pending[0]?.answer(jordan);
    await settle();
    expect(pending[0]?.signal.aborted).toBe(true);
    expect(shown).toEqual(["loading", "loading", riley]);
  });

  it("shows nothing more after it is stopped", async () => {
    const { load, pending } = slowAnswers();
    const shown: (Session | "loading")[] = [];
    const loader = createSessionLoader(load, (session) => shown.push(session));
    loader.reload();
    loader.stop();
    pending[0]?.answer(jordan);
    await settle();
    expect(shown).toEqual(["loading"]);
  });
});
