import { type FormEvent, useEffect, useState } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "./components/alert";
import { AuthLayout } from "./components/auth-layout";
import { Button } from "./components/button";
import { Field, FieldGroup, Label } from "./components/fieldset";
import { Heading } from "./components/heading";
import { Input } from "./components/input";
import { Text, TextLink } from "./components/text";
import { onPageReturn, type PageEvents } from "./page-return";
import { loadSession, type Session, signIn, type SignInFailure } from "./session";

/** Only `replace`, so the form leaves the history and going back never shows it again. */
type Leave = Pick<Location, "replace">;

/**
 * What a direct visit to /sign-in shows: the form only to someone the API calls signed out. A person who is signed in
 * goes to the start page, and so does everyone when the API has no sign-in, such as an older one, or cannot say.
 */
export async function signInPageFor(signal: AbortSignal): Promise<"form" | "start"> {
  return (await loadSession(signal)).kind === "signed-out" ? "form" : "start";
}

/** Sends the form. After a sign-in the start page takes the place of the form; a failure is given back to show. */
export async function sendSignIn(email: string, password: string, location: Leave): Promise<SignInFailure | undefined> {
  const result = await signIn(email, password);
  if (result !== "signed-in") return result;
  location.replace("/");
  return undefined;
}

/**
 * Asks again who is signed in each time the page is seen again, as after signing in in another tab. A person who is
 * signed in goes to the start page. `reset` makes the form usable again only when the browser shows the page from its
 * cache, where a sign-in that was sent has long ended. A focus while a sign-in is on its way leaves the form as it is.
 */
export function recheckOnReturn(
  events: PageEvents,
  location: Leave,
  reset: () => void,
  load: (signal: AbortSignal) => Promise<Session> = loadSession,
): () => void {
  let controller: AbortController | undefined;
  const onPageShow = (event: Event) => {
    if ("persisted" in event && event.persisted === true) reset();
  };
  events.window.addEventListener("pageshow", onPageShow);
  const stopWatching = onPageReturn(events, () => {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    void load(current.signal).then((session) => {
      if (!current.signal.aborted && session.kind === "signed-in") location.replace("/");
    });
  });
  return () => {
    events.window.removeEventListener("pageshow", onPageShow);
    stopWatching();
    controller?.abort();
  };
}

/** One message for each failure. A wrong password and an unknown email read the same. */
export function failureMessage(failure: SignInFailure): string {
  if (failure === "wrong") return "The email or the password is not right.";
  if (failure === "too-many") return "Too many tries. Wait a few minutes, then try again.";
  return "Signing in is not possible right now. Try again later.";
}

type Props = { sending: boolean; failure: SignInFailure | undefined; onSubmit: (event: FormEvent<HTMLFormElement>) => void; onDismiss: () => void };

/** The form itself, without state, so it can be drawn in a test. */
export function SignInForm({ sending, failure, onSubmit, onDismiss }: Props) {
  return (
    <AuthLayout>
      <form onSubmit={onSubmit} className="grid w-full max-w-sm grid-cols-1 gap-8">
        <Heading>Sign in to Rainy Day</Heading>
        <FieldGroup>
          <Field>
            <Label>Email</Label>
            <Input type="email" name="email" autoComplete="username" required />
          </Field>
          <Field>
            <Label>Password</Label>
            <Input type="password" name="password" autoComplete="current-password" required />
          </Field>
        </FieldGroup>
        <Button type="submit" className="w-full" disabled={sending}>
          {sending ? "Signing in…" : "Sign in"}
        </Button>
        <Text>
          <TextLink href="/">Back to the start page</TextLink>
        </Text>
      </form>
      <Alert open={failure !== undefined} onClose={onDismiss}>
        <AlertTitle>Sign-in failed</AlertTitle>
        <AlertDescription>{failure === undefined ? "" : failureMessage(failure)}</AlertDescription>
        <AlertActions>
          <Button onClick={onDismiss}>Try again</Button>
        </AlertActions>
      </Alert>
    </AuthLayout>
  );
}

/** The page at /sign-in. After a sign-in the start page loads again, and asks who is signed in. */
export function SignInPage() {
  const [page, setPage] = useState<"checking" | "form">("checking");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<SignInFailure | undefined>(undefined);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSending(true);
    void sendSignIn(String(form.get("email") ?? ""), String(form.get("password") ?? ""), window.location).then((result) => {
      if (result === undefined) return;
      setSending(false);
      setFailure(result);
    });
  };

  useEffect(() => {
    const controller = new AbortController();
    void signInPageFor(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      if (next === "start") window.location.replace("/");
      else setPage("form");
    });
    return () => controller.abort();
  }, []);

  useEffect(() => recheckOnReturn({ window, document }, window.location, () => setSending(false)), []);

  if (page === "checking") return null;
  return <SignInForm sending={sending} failure={failure} onSubmit={onSubmit} onDismiss={() => setFailure(undefined)} />;
}
