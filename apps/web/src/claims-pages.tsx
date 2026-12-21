import { type FormEvent, Fragment, type ReactNode, useEffect, useState } from "react";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { DescriptionDetails, DescriptionList, DescriptionTerm } from "./components/description-list";
import { Description as FieldHint, ErrorMessage, Field, FieldGroup, Fieldset, Label, Legend } from "./components/fieldset";
import { Heading } from "./components/heading";
import { Input } from "./components/input";
import { Select } from "./components/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text, TextLink } from "./components/text";
import { Textarea } from "./components/textarea";
import {
  CLAIM_STATUSES,
  type Claim,
  type ClaimPage,
  type ClaimStatus,
  claimsAddress,
  createClaimPager,
  createFilingSender,
  type FormErrors,
  fileClaim,
  type ListState,
  type ListView,
  loadClaim,
  loadClaims,
  type Outcome,
  statusFromSearch,
  UNCONFIRMED_MESSAGE,
} from "./claims";
import { DocumentsSection } from "./documents-section";
import { centsFromDollars, money } from "./money";
import type { Organisation, Session } from "./session";

export const statusColor: Record<string, "amber" | "sky" | "lime" | "red"> = { open: "amber", "in review": "sky", approved: "lime", rejected: "red" };

const NOT_AVAILABLE = "Claims are not available yet.";

/** What a claim page shows for the session: the organisation whose claims it may show, or a message instead. */
export type Gate = { kind: "organisation"; organisation: Organisation } | { kind: "loading" } | { kind: "sign-in" } | { kind: "message"; text: string };

export function claimsGate(session: Session | "loading"): Gate {
  if (session === "loading") return { kind: "loading" };
  if (session.kind === "signed-out") return { kind: "sign-in" };
  if (session.kind === "unavailable") return { kind: "message", text: "Signing in is not possible right now, so claims cannot be shown." };
  const { organisation } = session;
  // An older API names no organisation, and has no claims either.
  if (organisation === undefined) return { kind: "message", text: NOT_AVAILABLE };
  if (organisation === null) return { kind: "message", text: "Your account has no organisation yet." };
  if (organisation === "unavailable") return { kind: "message", text: "Your organisation's data cannot be loaded right now." };
  return { kind: "organisation", organisation };
}

function SignInLink({ what }: { what: string }) {
  return (
    <Text className="mt-4">
      <TextLink href="/sign-in">Sign in</TextLink> to see {what}.
    </Text>
  );
}

/**
 * The organisation a claim page shows, with the person and organisation it belongs to as one text, and the newest
 * answer about the session that confirmed them. Each new confirmation lets a list load its first page again.
 */
export type Held = { owner: string; organisation: Organisation; confirmedBy: Session };

/**
 * The organisation whose content stays mounted. The session is asked again whenever the page is seen again, and while
 * that runs the content is kept, such as a half-filled form. A new answer of the same person and organisation keeps it
 * too; another person or organisation, or none, lets it go.
 */
export function holdThroughRecheck(held: Held | undefined, session: Session | "loading"): Held | undefined {
  if (session === "loading") return held;
  const gate = claimsGate(session);
  if (gate.kind !== "organisation" || session.kind !== "signed-in") return undefined;
  const owner = `${session.email ?? session.name} ${gate.organisation.id}`;
  if (held?.owner !== owner) return { owner, organisation: gate.organisation, confirmedBy: session };
  return held.confirmedBy === session ? held : { ...held, confirmedBy: session };
}

/**
 * Held content: shown only once the session confirmed its owner again. While the session is being asked it stays
 * mounted, so nothing typed is lost, but hidden and inert, so it can be neither seen nor used.
 */
export function HeldContent({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <>
      {pending && <Text className="mt-4">Loading…</Text>}
      <div hidden={pending} inert={pending}>
        {children}
      </div>
    </>
  );
}

/** The page's content once the session allows it, else the message that stands in its place. */
export function ClaimsGate({
  session,
  children,
}: {
  session: Session | "loading";
  /** `pending` is true while the session is checked again, when the content stays but must not act. */
  children: (organisation: Organisation, confirmedBy: Session, pending: boolean) => ReactNode;
}) {
  const [held, setHeld] = useState<Held>();
  const next = holdThroughRecheck(held, session);
  // Follows the session during the render, so the content of another person never shows even for one frame.
  if (next !== held) setHeld(next);
  // A new owner starts the content afresh, so nothing typed for another person or organisation stays.
  if (next !== undefined) {
    return (
      <HeldContent key={next.owner} pending={session === "loading"}>
        {children(next.organisation, next.confirmedBy, session === "loading")}
      </HeldContent>
    );
  }
  const gate = claimsGate(session);
  if (gate.kind === "loading" || gate.kind === "organisation") return <Text className="mt-4">Loading…</Text>;
  if (gate.kind === "sign-in") return <SignInLink what="your claims" />;
  return <Text className="mt-4">{gate.text}</Text>;
}

/** A description in a list: at most two lines in a bounded column. The detail page shows all of it. */
export function Description({ text }: { text: string }) {
  return (
    <div className="line-clamp-2 max-w-xs min-w-48 break-words whitespace-normal" title={text}>
      {text}
    </div>
  );
}

/** The claims that are shown, with a way to the next page. Without state, so a test can draw it. */
export function ClaimTable({ view, onLoadMore }: { view: ListView; onLoadMore: () => void }) {
  if (view.kind === "loading") return <Text className="mt-4">Loading…</Text>;
  if (view.kind === "signed-out") return <SignInLink what="your claims" />;
  if (view.kind === "not-available") return <Text className="mt-4">{NOT_AVAILABLE}</Text>;
  if (view.kind === "failed") return <Text className="mt-4">The claims cannot be loaded right now.</Text>;
  if (view.claims.length === 0) return <Text className="mt-4">There are no claims here.</Text>;
  return (
    <>
      <Table className="mt-4">
        <TableHead>
          <TableRow>
            <TableHeader>Claim</TableHeader>
            <TableHeader>Policy</TableHeader>
            <TableHeader>Holder</TableHeader>
            <TableHeader>What happened</TableHeader>
            <TableHeader>Status</TableHeader>
            <TableHeader className="text-right">Amount</TableHeader>
            <TableHeader>Reported</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {view.claims.map((claim) => (
            <TableRow key={claim.id} href={`/claims/${claim.id}`} title={`Claim ${claim.id}`}>
              <TableCell className="tabular-nums">{claim.id}</TableCell>
              <TableCell className="tabular-nums">{claim.policyNumber}</TableCell>
              <TableCell>{claim.holderName}</TableCell>
              <TableCell>
                <Description text={claim.description} />
              </TableCell>
              <TableCell>
                <Badge color={statusColor[claim.status] ?? "zinc"}>{claim.status}</Badge>
              </TableCell>
              <TableCell className="text-right tabular-nums">{money(claim.amountCents)}</TableCell>
              <TableCell className="tabular-nums">{claim.reportedOn}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {view.more === "failed" && <Text className="mt-4">The next claims cannot be loaded right now. Try again.</Text>}
      {view.nextCursor !== null && (
        <div className="mt-6 flex justify-center">
          <Button outline onClick={onLoadMore} disabled={view.more === "loading"}>
            {view.more === "loading" ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
    </>
  );
}

/** The filter, and the way to file a claim once the list shows that this API has claims. Without state. */
export function ClaimListTools({ status, view, onStatus }: { status: ClaimStatus | undefined; view: ListView; onStatus: (value: string) => void }) {
  return (
    <div className="mt-6 flex items-end justify-between gap-4">
      <Field className="w-48">
        <Label>Status</Label>
        <Select name="status" value={status ?? ""} onChange={(event) => onStatus(event.target.value)}>
          <option value="">Every status</option>
          {CLAIM_STATUSES.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </Select>
      </Field>
      {view.kind === "shown" && <Button href="/claims/new">File a claim</Button>}
    </div>
  );
}

/** The list of the organisation's claims. The status filter is kept in the address. */
/** `confirmedBy` changes each time the session confirms the same person again, as after coming back to the page. */
function ClaimList({ organisation, confirmedBy }: { organisation: Organisation; confirmedBy: Session }) {
  const [status, setStatus] = useState<ClaimStatus | undefined>(() => statusFromSearch(window.location.search));
  const key = `${organisation.id} ${status ?? ""}`;
  const [state, setState] = useState<ListState>();
  const [pager] = useState(() => createClaimPager((query, signal) => loadClaims(organisation.id, query, signal), setState));
  // Only what belongs to this organisation and filter counts, so a late answer for another never shows.
  const view: ListView = state?.key === key ? state.view : { kind: "loading" };

  useEffect(() => {
    pager.start(key, status);
  }, [pager, key, status, confirmedBy]);
  useEffect(() => () => pager.stop(), [pager]);

  const changeStatus = (value: string) => {
    const next = CLAIM_STATUSES.find((item) => item === value);
    window.history.replaceState(null, "", claimsAddress(next));
    setStatus(next);
  };

  return (
    <>
      <ClaimListTools status={status} view={view} onStatus={changeStatus} />
      <ClaimTable view={view} onLoadMore={() => pager.more()} />
    </>
  );
}

export function ClaimListPage({ session }: { session: Session | "loading" }) {
  return (
    <>
      <Heading>Claims</Heading>
      <ClaimsGate session={session}>{(organisation, confirmedBy) => <ClaimList organisation={organisation} confirmedBy={confirmedBy} />}</ClaimsGate>
    </>
  );
}

type FormProps = { sending: boolean; errors: FormErrors; unconfirmed?: boolean; onSubmit: (event: FormEvent<HTMLFormElement>) => void };

/** The form for a new claim, without state, so a test can draw it. */
export function ClaimForm({ sending, errors, unconfirmed = false, onSubmit }: FormProps) {
  return (
    <form onSubmit={onSubmit} className="mt-6 max-w-xl" noValidate>
      {/* Locked while sending, so nothing typed afterwards is lost by the move to the claim's page. */}
      <Fieldset disabled={sending}>
        <Legend>What happened</Legend>
        <FieldGroup>
          <Field>
            <Label>Policy number</Label>
            <Input name="policyNumber" maxLength={40} invalid={errors.policyNumber !== undefined} />
            {errors.policyNumber && <ErrorMessage>{errors.policyNumber}</ErrorMessage>}
          </Field>
          <Field>
            <Label>Description</Label>
            <FieldHint>Up to {DESCRIPTION_LIMIT.toLocaleString("en-US")} characters.</FieldHint>
            {/* No maxLength: the browser would cut a long paste without saying so. */}
            <Textarea name="description" rows={4} invalid={errors.description !== undefined} />
            {errors.description && <ErrorMessage>{errors.description}</ErrorMessage>}
          </Field>
          <Field>
            <Label>Amount in dollars</Label>
            <Input name="amount" inputMode="decimal" invalid={errors.amountCents !== undefined} />
            {errors.amountCents && <ErrorMessage>{errors.amountCents}</ErrorMessage>}
          </Field>
        </FieldGroup>
      </Fieldset>
      {errors.form && (
        <Text role="alert" className="mt-6">
          {errors.form}
        </Text>
      )}
      {unconfirmed && (
        <Text role="alert" className="mt-6">
          {UNCONFIRMED_MESSAGE} <TextLink href="/claims">Go to your claims</TextLink>
        </Text>
      )}
      <div className="mt-8 flex gap-4">
        <Button type="submit" disabled={sending}>
          {sending ? "Filing…" : "File the claim"}
        </Button>
        {/* Leaving while a claim is on its way would hide whether it was filed. */}
        {!sending && (
          <Button plain href="/claims">
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

const DESCRIPTION_LIMIT = 2_000;

/** The inputs of the form, or the errors of the amount and a too long description. The API checks the rest. */
export function readForm(form: FormData): { ok: true; claim: { policyNumber: string; description: string; amountCents: number } } | { ok: false; errors: FormErrors } {
  const amountCents = centsFromDollars(String(form.get("amount") ?? ""));
  const description = String(form.get("description") ?? "");
  const errors: FormErrors = {};
  if (amountCents === undefined) errors.amountCents = "Enter an amount in dollars, such as 120.50.";
  if (description.length > DESCRIPTION_LIMIT) errors.description = `Keep it to ${DESCRIPTION_LIMIT.toLocaleString("en-US")} characters; this has ${description.length.toLocaleString("en-US")}.`;
  if (amountCents === undefined || description.length > DESCRIPTION_LIMIT) return { ok: false, errors };
  return { ok: true, claim: { policyNumber: String(form.get("policyNumber") ?? ""), description: String(form.get("description") ?? ""), amountCents } };
}

/** After a filing, the claim's page takes the place of the form, so going back never shows the sent form again. */
export function goToFiledClaim(location: Pick<Location, "replace">, claim: Pick<Claim, "id">): void {
  location.replace(`/claims/${claim.id}`);
}

/** Whether the form may show: only once the list has answered, so an API without claims never gets a filing. */
export type FilingAccess = { kind: "form" } | { kind: "loading" } | { kind: "sign-in" } | { kind: "message"; text: string };

export function filingAccess(probe: Outcome<ClaimPage> | "loading"): FilingAccess {
  if (probe === "loading") return { kind: "loading" };
  if (probe.kind === "loaded") return { kind: "form" };
  if (probe.kind === "signed-out") return { kind: "sign-in" };
  if (probe.kind === "failed") return { kind: "message", text: "Claims cannot be filed right now." };
  return { kind: "message", text: NOT_AVAILABLE };
}

function NewClaim({ organisation }: { organisation: Organisation }) {
  const [probe, setProbe] = useState<Outcome<ClaimPage> | "loading">("loading");
  const [sending, setSending] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [ended, setEnded] = useState<"signed-out" | "not-available">();
  // This form belongs to one person and organisation; it goes away when either changes, and so does every answer for it.
  const [sender] = useState(() =>
    createFilingSender(
      (claim) => fileClaim(organisation.id, claim),
      (filing) => {
        if (filing.kind === "filed") return goToFiledClaim(window.location, filing.claim);
        setSending(false);
        if (filing.kind === "invalid") setErrors(filing.errors);
        else if (filing.kind === "unconfirmed") setUnconfirmed(true);
        else setEnded(filing.kind);
      },
    ),
  );

  useEffect(() => {
    sender.start();
    return () => sender.stop();
  }, [sender]);

  useEffect(() => {
    const controller = new AbortController();
    void loadClaims(organisation.id, { limit: 1 }, controller.signal).then((outcome) => {
      if (!controller.signal.aborted) setProbe(outcome);
    });
    return () => controller.abort();
  }, [organisation.id]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const read = readForm(new FormData(event.currentTarget));
    setUnconfirmed(false);
    if (!read.ok) return setErrors(read.errors);
    setSending(true);
    setErrors({});
    sender.send(read.claim);
  };

  const access: FilingAccess = ended === "signed-out" ? { kind: "sign-in" } : ended === "not-available" ? filingAccess({ kind: "not-available" }) : filingAccess(probe);
  if (access.kind === "loading") return <Text className="mt-4">Loading…</Text>;
  if (access.kind === "sign-in") return <SignInLink what="your claims" />;
  if (access.kind === "message") return <Text className="mt-4">{access.text}</Text>;
  return <ClaimForm sending={sending} errors={errors} unconfirmed={unconfirmed} onSubmit={onSubmit} />;
}

export function NewClaimPage({ session }: { session: Session | "loading" }) {
  return (
    <>
      <Heading>File a claim</Heading>
      <ClaimsGate session={session}>{(organisation) => <NewClaim organisation={organisation} />}</ClaimsGate>
    </>
  );
}

/** One claim, or what stands in its place. Without state, so a test can draw it. */
export function ClaimDetails({ outcome }: { outcome: Outcome<Claim> | "loading" }) {
  if (outcome === "loading") return <Text className="mt-4">Loading…</Text>;
  if (outcome.kind === "signed-out") return <SignInLink what="this claim" />;
  if (outcome.kind === "not-found") return <Text className="mt-4">This claim was not found.</Text>;
  if (outcome.kind === "not-available") return <Text className="mt-4">{NOT_AVAILABLE}</Text>;
  if (outcome.kind === "failed") return <Text className="mt-4">The claim cannot be loaded right now.</Text>;
  const claim = outcome.value;
  const rows: [string, ReactNode][] = [
    ["Policy", claim.policyNumber],
    ["Product", claim.product],
    ["Holder", claim.holderName],
    ["What happened", <span className="whitespace-pre-wrap break-words">{claim.description}</span>],
    ["Status", <Badge color={statusColor[claim.status] ?? "zinc"}>{claim.status}</Badge>],
    ["Amount", money(claim.amountCents)],
    ["Reported", claim.reportedOn],
    ["Reported through", claim.channel],
    ["Decided", claim.decidedOn ?? "Not yet"],
  ];
  return (
    <DescriptionList className="mt-6">
      {rows.map(([term, details]) => (
        <Fragment key={term}>
          <DescriptionTerm>{term}</DescriptionTerm>
          <DescriptionDetails>{details}</DescriptionDetails>
        </Fragment>
      ))}
    </DescriptionList>
  );
}

function ClaimDetail({ organisation, id, pending }: { organisation: Organisation; id: number | undefined; pending: boolean }) {
  const key = `${organisation.id} ${id ?? ""}`;
  const [shown, setShown] = useState<{ key: string; outcome: Outcome<Claim> }>();
  const outcome = id === undefined ? { kind: "not-found" as const } : shown?.key === key ? shown.outcome : "loading";

  useEffect(() => {
    if (id === undefined) return;
    const controller = new AbortController();
    void loadClaim(organisation.id, id, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setShown({ key, outcome: loaded });
    });
    return () => controller.abort();
  }, [organisation.id, id, key]);

  return (
    <>
      <ClaimDetails outcome={outcome} />
      {outcome !== "loading" && outcome.kind === "loaded" && (
        <DocumentsSection key={`${organisation.id} ${outcome.value.id}`} organisationId={organisation.id} claimId={outcome.value.id} pending={pending} />
      )}
    </>
  );
}

export function ClaimDetailPage({ session, id }: { session: Session | "loading"; id: number | undefined }) {
  return (
    <>
      <Heading>{id === undefined ? "Claim" : `Claim ${id}`}</Heading>
      <Text className="mt-2">
        <TextLink href="/claims">Back to the claims</TextLink>
      </Text>
      <ClaimsGate session={session}>{(organisation, _confirmedBy, pending) => <ClaimDetail organisation={organisation} id={id} pending={pending} />}</ClaimsGate>
    </>
  );
}
