import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { Description as FieldHint, ErrorMessage, Field, FieldGroup, Fieldset, Label, Legend } from "./components/fieldset";
import { Heading, Subheading } from "./components/heading";
import { Input } from "./components/input";
import { Select } from "./components/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text, TextLink } from "./components/text";
import { Textarea } from "./components/textarea";
import {
  ALREADY_DECIDED,
  CLAIM_STATUSES,
  type Claim,
  type ClaimPage,
  type ClaimStatus,
  claimsAddress,
  createClaimPager,
  createFilingSender,
  DECISION_UNCONFIRMED,
  type DecisionAction,
  type DecisionResult,
  DECISIONS_NOT_AVAILABLE,
  decideClaim,
  DETAILS_CHANGED_BEFORE_DECISION,
  OLDER_API_DECISION,
  type FormErrors,
  fileClaim,
  INCIDENT_NOT_AVAILABLE,
  isUndecided,
  type ListState,
  type ListView,
  loadClaim,
  loadClaims,
  type NewClaim as NewClaimInput,
  NOTE_LIMIT,
  type Outcome,
  OWNER_FILTERS,
  type OwnerFilter,
  ownerFromSearch,
  stageFromSearch,
  statusFromSearch,
  UNCONFIRMED_MESSAGE,
} from "./claims";
import { checkFiledIncident, statusColor, todayInUtc, UNASSIGNED, UNKNOWN_OWNER } from "./claim-file";
import { ClaimFacts, DetailsSection, IncidentFields } from "./claim-file-sections";
import { ConditionsSection } from "./conditions-section";
import { DocumentsSection } from "./documents-section";
import { HistorySection } from "./history-section";
import { type NoteDraftValue, NotesSection } from "./notes-section";
import { noteDraftFor, type StaffNoteDraft } from "./notes";
import { type Answered, OwnerSection, type Reloading, sectionsReloading, settleAnswer } from "./owner-section";
import { centsFromDollars, money } from "./money";
import { allows, isOwnClaim } from "./permissions";
import type { Organisation, Session } from "./session";
import { StageSection } from "./stage-section";
import { type Stage, stageColor, stageLabel, STAGES } from "./stages";

// Kept with the claim's details since they show there too; named here as well for the pages that use them.
export { DECIDED_BEFORE_SIGN_IN, NOT_RECORDED, statusColor, UNASSIGNED, UNKNOWN_OWNER } from "./claim-file";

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

export function SignInLink({ what }: { what: string }) {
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
 * too, even when only the role or the permissions changed; another person or organisation, or none, lets it go. What
 * the person may do is always read from the newest answer, `confirmedBy`.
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
export function ClaimTable({ view, onLoadMore, onClearOwner, onClearStage }: { view: ListView; onLoadMore: () => void; onClearOwner?: () => void; onClearStage?: () => void }) {
  if (view.kind === "loading") return <Text className="mt-4">Loading…</Text>;
  if (view.kind === "signed-out") return <SignInLink what="your claims" />;
  if (view.kind === "not-available") return <Text className="mt-4">{NOT_AVAILABLE}</Text>;
  if (view.kind === "owner-filter-not-available") {
    return (
      <div className="mt-4 flex flex-col items-start gap-4">
        <Text>{OWNER_FILTER_NOT_AVAILABLE}</Text>
        {onClearOwner && (
          <Button plain onClick={onClearOwner}>
            {SHOW_EVERY_OWNER}
          </Button>
        )}
      </div>
    );
  }
  if (view.kind === "stage-filter-not-available") {
    return (
      <div className="mt-4 flex flex-col items-start gap-4">
        <Text>{STAGE_FILTER_NOT_AVAILABLE}</Text>
        {onClearStage && (
          <Button plain onClick={onClearStage}>
            {SHOW_EVERY_STAGE}
          </Button>
        )}
      </div>
    );
  }
  if (view.kind === "failed") return <Text className="mt-4">The claims cannot be loaded right now.</Text>;
  if (view.claims.length === 0) return <Text className="mt-4">There are no claims here.</Text>;
  // An older API names no owners, so the column is left out rather than shown empty.
  const withOwner = view.claims.some((claim) => claim.ownerId !== undefined);
  // An older API names no stages either.
  const withStage = view.claims.some((claim) => claim.stage !== undefined);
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
            {withStage && <TableHeader>Stage</TableHeader>}
            {withOwner && <TableHeader>Owner</TableHeader>}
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
              {withStage && <TableCell>{stageCell(claim)}</TableCell>}
              {withOwner && <TableCell>{ownerCell(claim)}</TableCell>}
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

/** The owner in the list: a row from an older API, on a page mixed with newer rows, names no owner at all. */
export const ownerCell = (claim: Pick<Claim, "owner" | "ownerId">) => (claim.ownerId === undefined ? UNKNOWN_OWNER : (claim.owner ?? UNASSIGNED));
export const OWNER_FILTER_NOT_AVAILABLE = "Filtering by owner is not available yet.";
export const SHOW_EVERY_OWNER = "Show claims of every owner";

/** The stage in the list: a row from an older API, on a page mixed with newer rows, names no stage at all. */
export function stageCell(claim: Pick<Claim, "stage">): ReactNode {
  if (claim.stage === undefined) return UNKNOWN_STAGE;
  return <Badge color={stageColor(claim.stage)}>{stageLabel(claim.stage)}</Badge>;
}
export const UNKNOWN_STAGE = "Unknown";
export const STAGE_FILTER_NOT_AVAILABLE = "Filtering by stage is not available yet.";
export const SHOW_EVERY_STAGE = "Show claims of every stage";

/** The query part of a list address, which every filter is read from. */
export const searchOf = (address: string) => (address.includes("?") ? address.slice(address.indexOf("?")) : "");

/**
 * The filters, and the way to file a claim once the list shows that this API has claims and the role may file. "Mine"
 * is offered only to a role that can own claims. Without state.
 */
export function ClaimListTools({
  status,
  owner,
  stage,
  view,
  canFile,
  canOwn,
  onStatus,
  onOwner,
  onStage,
}: {
  status: ClaimStatus | undefined;
  owner: OwnerFilter | undefined;
  stage?: Stage | undefined;
  view: ListView;
  canFile: boolean;
  canOwn: boolean;
  onStatus: (value: string) => void;
  onOwner: (value: string) => void;
  onStage?: (value: string) => void;
}) {
  return (
    <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex flex-col gap-4 sm:flex-row">
        <Field className="w-full sm:w-48">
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
        <Field className="w-full sm:w-48">
          <Label>Owner</Label>
          <Select name="owner" value={owner ?? ""} onChange={(event) => onOwner(event.target.value)}>
            <option value="">Anyone</option>
            {canOwn && <option value="mine">Mine</option>}
            <option value="unassigned">{UNASSIGNED}</option>
          </Select>
        </Field>
        <Field className="w-full sm:w-48">
          <Label>Stage</Label>
          <Select name="stage" value={stage ?? ""} onChange={(event) => onStage?.(event.target.value)}>
            <option value="">Every stage</option>
            {STAGES.map((item) => (
              <option key={item} value={item}>
                {stageLabel(item)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {view.kind === "shown" && canFile && <Button href="/claims/new">File a claim</Button>}
    </div>
  );
}

/**
 * The owner filter that is sent: "mine" only for a role that can own claims, else none. The filter asked for still
 * goes to the pager, so an API that does not know owners at all is told apart from a role that may not own.
 */
export const ownerFilterFor = (owner: OwnerFilter | undefined, canOwn: boolean): OwnerFilter | undefined => (owner === "mine" && !canOwn ? undefined : owner);

/**
 * The addresses of the list after a change of one filter, from the filters the address holds now. Each keeps the
 * other filters; a value that is no filter clears that one.
 */
export function listAddresses({ status, owner, stage }: { status: ClaimStatus | undefined; owner: OwnerFilter | undefined; stage: Stage | undefined }) {
  return {
    status: (value: string) => claimsAddress(CLAIM_STATUSES.find((item) => item === value), owner, stage),
    owner: (value: string) => claimsAddress(status, OWNER_FILTERS.find((item) => item === value), stage),
    stage: (value: string) => claimsAddress(status, owner, STAGES.find((item) => item === value)),
    clearOwner: claimsAddress(status, undefined, stage),
    clearStage: claimsAddress(status, owner),
  };
}

/**
 * The list of the organisation's claims. Every filter is kept in the address. `confirmedBy` changes each time the
 * session confirms the same person again, as after coming back to the page.
 */
function ClaimList({ organisation, confirmedBy }: { organisation: Organisation; confirmedBy: Session }) {
  // The filters are read from the address, so what it says and what is shown never part.
  const [search, setSearch] = useState(() => window.location.search);
  const status = statusFromSearch(search);
  const ownerChoice = ownerFromSearch(search);
  const stage = stageFromSearch(search);
  const canOwn = allows(confirmedBy, "claims.own");
  const owner = ownerFilterFor(ownerChoice, canOwn);
  const key = `${organisation.id} ${status ?? ""} ${ownerChoice ?? ""} ${stage ?? ""}`;
  const [state, setState] = useState<ListState>();
  const [pager] = useState(() => createClaimPager((query, signal) => loadClaims(organisation.id, query, signal), setState));
  // Only what belongs to this organisation and these filters counts, so a late answer for another never shows.
  const view: ListView = state?.key === key ? state.view : { kind: "loading" };

  useEffect(() => {
    pager.start(key, { status, owner, asked: ownerChoice, stage });
  }, [pager, key, status, owner, ownerChoice, stage, confirmedBy]);
  useEffect(() => () => pager.stop(), [pager]);

  const go = (address: string) => {
    window.history.replaceState(null, "", address);
    setSearch(searchOf(address));
  };
  const addresses = listAddresses({ status, owner: ownerChoice, stage });

  return (
    <>
      <ClaimListTools
        status={status}
        owner={owner}
        stage={stage}
        view={view}
        canFile={allows(confirmedBy, "claims.file")}
        canOwn={canOwn}
        onStatus={(value) => go(addresses.status(value))}
        onOwner={(value) => go(addresses.owner(value))}
        onStage={(value) => go(addresses.stage(value))}
      />
      <ClaimTable view={view} onLoadMore={() => pager.more()} onClearOwner={() => go(addresses.clearOwner)} onClearStage={() => go(addresses.clearStage)} />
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

type FormProps = {
  sending: boolean;
  errors: FormErrors;
  unconfirmed?: boolean;
  /** Whether the form asks for the incident details, which only an API that files them gets. */
  incidentFields?: boolean;
  /** The API no longer files with incident details: nothing was filed, and what was typed stays. */
  incidentNotAvailable?: boolean;
  /** Today in UTC, the latest day of an incident. */
  today?: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
};

/** The form for a new claim, without state, so a test can draw it. */
export function ClaimForm({ sending, errors, unconfirmed = false, incidentFields = false, incidentNotAvailable = false, today = todayInUtc(new Date()), onSubmit }: FormProps) {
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
          {incidentFields && <IncidentFields errors={errors} today={today} required />}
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
      {incidentNotAvailable && (
        <Text role="alert" className="mt-6">
          {INCIDENT_NOT_AVAILABLE}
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

/**
 * The inputs of the form, or the errors of the amount and a too long description, and with `incidentFields` those of
 * the incident details. The API checks the rest.
 */
export function readForm(form: FormData, incidentFields = false, today = todayInUtc(new Date())): { ok: true; claim: NewClaimInput } | { ok: false; errors: FormErrors } {
  const text = (name: string) => String(form.get(name) ?? "");
  const amountCents = centsFromDollars(text("amount"));
  const description = text("description");
  const errors: FormErrors = {};
  if (amountCents === undefined) errors.amountCents = "Enter an amount in dollars, such as 120.50.";
  if (description.length > DESCRIPTION_LIMIT) errors.description = `Keep it to ${DESCRIPTION_LIMIT.toLocaleString("en-US")} characters; this has ${description.length.toLocaleString("en-US")}.`;
  const incident = incidentFields ? checkFiledIncident({ incidentOn: text("incidentOn"), incidentPlace: text("incidentPlace"), cause: text("cause") }, today) : undefined;
  if (incident !== undefined && !incident.ok) Object.assign(errors, incident.errors);
  if (amountCents === undefined || Object.keys(errors).length > 0) return { ok: false, errors };
  const claim: NewClaimInput = { policyNumber: text("policyNumber"), description, amountCents };
  if (incident?.ok) claim.incident = incident.incident;
  return { ok: true, claim };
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

export const CANNOT_FILE = "Your role cannot file claims.";

/** The filing page for the person: a message when their role cannot file, before anything is asked of the API. */
export function NewClaim({ organisation, confirmedBy }: { organisation: Organisation; confirmedBy: Session }) {
  if (!allows(confirmedBy, "claims.file")) return <Text className="mt-4">{CANNOT_FILE}</Text>;
  return <Filing organisation={organisation} />;
}

function Filing({ organisation }: { organisation: Organisation }) {
  const [probe, setProbe] = useState<Outcome<ClaimPage> | "loading">("loading");
  const [sending, setSending] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [incidentNotAvailable, setIncidentNotAvailable] = useState(false);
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
        else if (filing.kind === "incident-not-available") setIncidentNotAvailable(true);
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

  // Only an API that says it files with incident details gets them, at their own address.
  const incidentFields = probe !== "loading" && probe.kind === "loaded" && probe.value.incidentDetails === true;
  const today = todayInUtc(new Date());

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const read = readForm(new FormData(event.currentTarget), incidentFields, today);
    setUnconfirmed(false);
    setIncidentNotAvailable(false);
    if (!read.ok) return setErrors(read.errors);
    setSending(true);
    setErrors({});
    sender.send(read.claim);
  };

  const access: FilingAccess = ended === "signed-out" ? { kind: "sign-in" } : ended === "not-available" ? filingAccess({ kind: "not-available" }) : filingAccess(probe);
  if (access.kind === "loading") return <Text className="mt-4">Loading…</Text>;
  if (access.kind === "sign-in") return <SignInLink what="your claims" />;
  if (access.kind === "message") return <Text className="mt-4">{access.text}</Text>;
  return (
    <ClaimForm
      sending={sending}
      errors={errors}
      unconfirmed={unconfirmed}
      incidentFields={incidentFields}
      incidentNotAvailable={incidentNotAvailable}
      today={today}
      onSubmit={onSubmit}
    />
  );
}

export function NewClaimPage({ session }: { session: Session | "loading" }) {
  return (
    <>
      <Heading>File a claim</Heading>
      <ClaimsGate session={session}>{(organisation, confirmedBy) => <NewClaim organisation={organisation} confirmedBy={confirmedBy} />}</ClaimsGate>
    </>
  );
}

/** One claim, or what stands in its place. Without state, so a test can draw it. */
export function ClaimDetails({ outcome, onRetry, today = todayInUtc(new Date()) }: { outcome: Outcome<Claim> | "loading"; onRetry?: () => void; today?: string }) {
  if (outcome === "loading") return <Text className="mt-4">Loading…</Text>;
  if (outcome.kind === "signed-out") return <SignInLink what="this claim" />;
  if (outcome.kind === "not-found") return <Text className="mt-4">This claim was not found.</Text>;
  if (outcome.kind === "not-available") return <Text className="mt-4">{NOT_AVAILABLE}</Text>;
  if (outcome.kind === "failed") {
    return (
      <>
        <Text className="mt-4">The claim cannot be loaded right now.</Text>
        {onRetry && (
          <Button outline className="mt-4" onClick={onRetry}>
            Try again
          </Button>
        )}
      </>
    );
  }
  return <ClaimFacts claim={outcome.value} today={today} />;
}


type DecisionFormProps = {
  note: string;
  sending: DecisionAction | undefined;
  /** Another change of the claim is on its way, so no decision may start. */
  busy?: boolean;
  error: string | undefined;
  onNote: (note: string) => void;
  onDecide: (action: DecisionAction) => void;
  /** The claim's blocking conditions that are open or received: while there are any, Approve is off. */
  openBlocking?: number | undefined;
};

/** Why Approve is off while blocking conditions are open, if it is. */
export function blockedApproval(openBlocking: number | undefined): string | undefined {
  if (openBlocking === undefined || openBlocking <= 0) return undefined;
  return openBlocking === 1
    ? "Approve is off while 1 blocking condition is open. Clear or waive it first."
    : `Approve is off while ${openBlocking} blocking conditions are open. Clear or waive them first.`;
}

/** The note and the two buttons, without state, so a test can draw it. */
export function DecisionForm({ note, sending, busy = false, error, onNote, onDecide, openBlocking }: DecisionFormProps) {
  const locked = sending !== undefined || busy;
  const blocked = blockedApproval(openBlocking);
  return (
    <div className="mt-6 max-w-xl">
      <Field disabled={sending !== undefined}>
        <Label>Note</Label>
        <FieldHint>Optional. Up to {NOTE_LIMIT.toLocaleString("en-US")} characters.</FieldHint>
        {/* No maxLength: the browser would cut a long paste without saying so. */}
        <Textarea name="note" rows={3} value={note} onChange={(event) => onNote(event.target.value)} invalid={error !== undefined} />
        {error && <ErrorMessage>{error}</ErrorMessage>}
      </Field>
      {blocked && <Text className="mt-6">{blocked}</Text>}
      <div className="mt-6 flex gap-4">
        <Button color="green" disabled={locked || blocked !== undefined} onClick={() => onDecide("approve")}>
          {sending === "approve" ? "Approving…" : "Approve"}
        </Button>
        <Button color="red" disabled={locked} onClick={() => onDecide("reject")}>
          {sending === "reject" ? "Rejecting…" : "Reject"}
        </Button>
      </div>
    </div>
  );
}

/** The message after a decision, if any. */
export function decisionMessage(result: DecisionResult | undefined): string | undefined {
  if (result === undefined || result.kind === "decided") return undefined;
  if (result.kind === "already-decided") return ALREADY_DECIDED;
  if (result.kind === "details-changed") return DETAILS_CHANGED_BEFORE_DECISION;
  if (result.kind === "older-api") return OLDER_API_DECISION;
  if (result.kind === "refused" || result.kind === "not-permitted" || result.kind === "conditions-open") return result.message;
  if (result.kind === "not-available") return DECISIONS_NOT_AVAILABLE;
  if (result.kind === "signed-out") return "Sign in again to decide this claim.";
  return DECISION_UNCONFIRMED;
}

/** What may be done about a claim's decision: whether the role decides, and whether the person filed the claim. */
export type DecisionAccess = { canDecide: boolean; ownClaim: boolean };

export const OWN_CLAIM = "You filed this claim, so someone else decides it.";

/**
 * The form shows on an undecided claim from an API that has decisions, which its claims show by carrying `decidedBy`,
 * null included, to a person whose role decides and who did not file it. It goes when an answer says decisions cannot
 * be made here, as after a rollback to an older API, that the person may not make it, or that someone decided first:
 * then no buttons show while their decision loads.
 */
export const offersDecision = (claim: Pick<Claim, "status" | "decidedBy">, result: DecisionResult | undefined, { canDecide, ownClaim }: DecisionAccess) =>
  canDecide &&
  !ownClaim &&
  claim.decidedBy !== undefined &&
  isUndecided(claim) &&
  result?.kind !== "not-available" && result?.kind !== "signed-out" && result?.kind !== "already-decided" && result?.kind !== "not-permitted";

export const DETAILS_TO_REVIEW = "The incident details changed. Review them before deciding.";

/**
 * Whether the claim shown holds incident details newer than the version the draft decision was written against. A claim
 * of an older API has no version, so nothing to review.
 */
export const detailsToReview = (claim: Pick<Claim, "detailsVersion">, seenVersion: number | undefined) =>
  typeof claim.detailsVersion === "number" && claim.detailsVersion !== seenVersion;

/** The version a decision names: the one its draft stands on, or none for a claim of an older API. */
export const versionToSend = (claim: Pick<Claim, "detailsVersion">, seenVersion: number | undefined) =>
  typeof claim.detailsVersion === "number" ? seenVersion : undefined;

type ReviewProps = {
  /** The details changed since the draft was written: no decision until the person says they reviewed them. */
  review?: boolean;
  onReviewed?: () => void;
};

/** The decision on a claim: the form while it is undecided, and what came of a decision. Without effects. */
export function DecisionArea({
  claim,
  result,
  canDecide,
  ownClaim,
  review = false,
  onReviewed,
  ...form
}: { claim: Claim; result: DecisionResult | undefined } & DecisionAccess & DecisionFormProps & ReviewProps) {
  const access = { canDecide, ownClaim };
  const offered = offersDecision(claim, result, access);
  // Once the claim is decided, an older failure says nothing more; only who came first still matters.
  const message = isUndecided(claim) || result?.kind === "already-decided" ? decisionMessage(result) : undefined;
  const ownUndecided = ownClaim && claim.decidedBy !== undefined && isUndecided(claim) && message === undefined;
  if (!offered && message === undefined && !ownUndecided) return null;
  return (
    <section className="mt-10">
      <Subheading>Decision</Subheading>
      {ownUndecided && <Text className="mt-4">{OWN_CLAIM}</Text>}
      {offered && review && (
        <div className="mt-4">
          <Text role="alert">{DETAILS_TO_REVIEW}</Text>
          <Button outline className="mt-4" disabled={form.busy} onClick={() => onReviewed?.()}>
            I have reviewed them
          </Button>
        </div>
      )}
      {offered && <DecisionForm {...form} busy={form.busy === true || review} openBlocking={claim.openBlockingConditions} />}
      {message && (
        <Text role="alert" className="mt-4">
          {message}
        </Text>
      )}
    </section>
  );
}

/**
 * What is left of a decision's result once the claim was loaded again. On a claim that is still undecided, a passing
 * failure, such as a session that ended or an answer that never came, no longer holds, so the buttons come back; the
 * draft note is kept by the page. On a decided claim the result stays, such as the notice that someone came first. That
 * the incident details changed stays on a claim that is still undecided, until the person decides again.
 */
export function resultAfterLoad(
  result: DecisionResult | undefined,
  claim: Pick<Claim, "status">,
  loadedAt: number,
  attemptAt: number,
): DecisionResult | undefined {
  if (result?.kind === "details-changed" && isUndecided(claim)) return result;
  // Someone added or reopened a blocking condition: its message stays until a claim loaded after the answer arrives.
  if (result?.kind === "conditions-open") return loadedAt >= attemptAt ? undefined : result;
  // A load that started before the attempt says nothing about it, so its warning stays.
  return isUndecided(claim) && loadedAt >= attemptAt ? undefined : result;
}

/** The error that keeps a note from being sent, if any. Counted without the spaces around it, as the API does. */
/** While the note is marked too long, each edit checks it again, so a corrected note is shown as fine before deciding. */
export const noteErrorAfterEdit = (shown: string | undefined, note: string): string | undefined =>
  shown === undefined ? undefined : checkNote(note);

export function checkNote(note: string): string | undefined {
  // Code points, as PostgreSQL's char_length counts them, so an emoji is one character.
  const { length } = [...note.trim()];
  if (length <= NOTE_LIMIT) return undefined;
  return `Keep the note to ${NOTE_LIMIT.toLocaleString("en-US")} characters; this has ${length.toLocaleString("en-US")}.`;
}

/**
 * Approves or rejects one claim. A decision shows the claim the API gave back; a claim someone else decided first is
 * loaded again, so the page shows their decision.
 */
type DecisionSectionProps = {
  organisationId: number;
  claim: Claim;
  /** The load generation at which the claim shown started loading. */
  loadedAt: number;
  /** Called when an attempt starts: makes every load on its way stale and gives the attempt's generation. */
  onAttempt: () => number;
  /**
   * Called for every answer, whatever it is: makes every load on its way stale, says whether nothing changed the
   * screen since the attempt, and gives the new generation, so only a load started after the answer can clear it.
   */
  onAnswered: (attemptAt: number) => Answered;
  /** The API confirmed a change and gave back the claim. */
  onChanged: (claim: Claim, answered: Answered) => void;
  onReload: () => void;
  /** Someone changed the claim first, answered at this generation: hold every change until a later load arrives. */
  onConflict?: ((answeredAt: number) => void) | undefined;
  /**
   * The draft note, kept by the page above the sections, so it stays when they are gone for a while, as when the claim
   * loaded again after a conflict failed, and comes back with them.
   */
  note: string;
  onNote: (note: string) => void;
  /**
   * The version of the incident details the draft decision was written against, kept with the draft note. A decision
   * sends it, so the API refuses one made on details the person never saw.
   */
  seenVersion?: number | undefined;
  /** The person reviewed the newer details, or made them: the draft now stands on this version. */
  onSeenVersion?: ((version: number | undefined) => void) | undefined;
  /** Something on the page is sending, so no other change may start. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
} & DecisionAccess;

function DecisionSection({
  organisationId,
  claim,
  loadedAt,
  onAttempt,
  onAnswered,
  onChanged,
  onReload,
  onConflict,
  note,
  onNote,
  seenVersion,
  onSeenVersion,
  busy,
  onBusy,
  canDecide,
  ownClaim,
}: DecisionSectionProps) {
  const review = detailsToReview(claim, seenVersion);
  const [sending, setSending] = useState<DecisionAction>();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<DecisionResult>();
  const [attemptAt, setAttemptAt] = useState(0);
  const [loaded, setLoaded] = useState(claim);
  // Each fresh load of the claim is a new object. Followed during the render, so the buttons come back at once.
  if (loaded !== claim) {
    setLoaded(claim);
    setResult(resultAfterLoad(result, claim, loadedAt, attemptAt));
  }

  const onDecide = (action: DecisionAction) => {
    if (busy || review) return;
    const problem = checkNote(note);
    setError(problem);
    if (problem !== undefined) return;
    setSending(action);
    setResult(undefined);
    const at = onAttempt();
    setAttemptAt(at);
    onBusy(true);
    // The version the draft stands on, so nothing is decided on details that changed since.
    void decideClaim(organisationId, claim.id, action, note, versionToSend(claim, seenVersion)).then((answer) => {
      const answered = onAnswered(at);
      setAttemptAt(answered.at);
      setSending(undefined);
      setResult(answer);
      settleAnswer(answer.kind === "already-decided" || answer.kind === "details-changed" || answer.kind === "conditions-open", answered, { onBusy, onConflict, onReload });
      if (answer.kind === "decided") onChanged(answer.claim, answered);
    });
  };

  return <DecisionArea claim={claim} result={result} canDecide={canDecide} ownClaim={ownClaim} review={review} onReviewed={() => onSeenVersion?.(claim.detailsVersion)} note={note} sending={sending} busy={busy} error={error} onNote={(next) => {
        onNote(next);
        setError((shown) => noteErrorAfterEdit(shown, next));
      }}
      onDecide={onDecide}
    />;
}

type StackProps = DecisionSectionProps & {
  /** Loaded again, and not arrived yet, with why. */
  reloading?: Reloading | undefined;
  pending: boolean;
  canUpload: boolean;
  /** The uploads and notes confirmed on the page, and how to count one more; the history loads again after each. */
  uploads?: number | undefined;
  onUploaded?: (() => void) | undefined;
  canOwn: boolean;
  canAssign: boolean;
  /** Whether the person's role may correct the incident details. */
  canEdit: boolean;
  /** Whether the person's role may move the stage before the decision, and after it. */
  canStage: boolean;
  canClose: boolean;
  /** Whether the person's role may add and change conditions, clear them, and waive them. */
  canManage?: boolean;
  canClear?: boolean;
  canWaive?: boolean;
  /** Whether the person's role may add notes, and corrections of them. */
  canAddNotes?: boolean;
  /** The note being written on this claim, kept by the page, and how to change it. */
  noteDraft?: NoteDraftValue;
  onNoteDraft?: (draft: NoteDraftValue) => void;
  /** A change of a condition was confirmed: the claim loads again, and every change waits for it. */
  onConditionChanged?: ((answered: Answered) => void) | undefined;
  personId: number | null | undefined;
};

const EMPTY_NOTE_DRAFT: NoteDraftValue = { body: "", target: null };
const ignoreNoteDraft = () => undefined;

/**
 * The incident details, the stage, the owner, the conditions, the decision, the documents, the notes and the history of
 * one claim, drawn with the page's sending state. Without state.
 */
export function SectionStack({
  pending,
  canUpload,
  uploads = 0,
  onUploaded,
  canOwn,
  canAssign,
  canEdit,
  canStage,
  canClose,
  canManage = false,
  canClear = false,
  canWaive = false,
  canAddNotes = false,
  noteDraft = EMPTY_NOTE_DRAFT,
  onNoteDraft = ignoreNoteDraft,
  onConditionChanged,
  personId,
  reloading,
  ...decision
}: StackProps) {
  const { organisationId, claim } = decision;
  const { canDecide: _canDecide, ownClaim: _ownClaim, ...changes } = decision;
  return (
    <>
      <DetailsSection
        {...changes}
        canEdit={canEdit}
        reloading={reloading}
        // The person's own correction: a draft that stood on the details before it stands on the new ones.
        onSaved={(before, after) => {
          if (decision.seenVersion === before) decision.onSeenVersion?.(after);
        }}
      />
      <StageSection {...changes} canStage={canStage} canClose={canClose} reloading={reloading} />
      <OwnerSection {...changes} canOwn={canOwn} canAssign={canAssign} personId={personId} reloading={reloading} />
      <ConditionsSection
        {...changes}
        canManage={canManage}
        canClear={canClear}
        canWaive={canWaive}
        reloading={reloading}
        uploads={uploads}
        onConditionChanged={(answered) => onConditionChanged?.(answered)}
      />
      <DecisionSection {...decision} />
      <DocumentsSection organisationId={organisationId} claimId={claim.id} pending={pending} canUpload={canUpload} onUploaded={onUploaded} />
      {/* A confirmed note counts as an upload, so the history loads again and shows it. */}
      <NotesSection
        organisationId={organisationId}
        claimId={claim.id}
        loadedAt={decision.loadedAt}
        canAdd={canAddNotes}
        draft={noteDraft}
        onDraft={onNoteDraft}
        onAdded={() => onUploaded?.()}
      />
      <HistorySection organisationId={organisationId} claimId={claim.id} loadedAt={decision.loadedAt} pending={pending} uploads={uploads} />
    </>
  );
}

/**
 * The sections of one claim. The page keys this once per claim, so no section has a key of its own. One change at a
 * time: while a take, an assignment or a decision is on its way, none of the others can start. After someone changed
 * the owner or decided first, none can start until the claim loaded again arrives.
 */
export function ClaimSections(props: Omit<StackProps, "busy" | "onBusy" | "reloading" | "onConflict" | "uploads" | "onUploaded" | "onConditionChanged">) {
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [waitingFor, setWaitingFor] = useState<{ at: number; reloading: Reloading }>();
  const reloading = sectionsReloading(waitingFor?.at, props.loadedAt) ? waitingFor?.reloading : undefined;
  const onChanged = (claim: Claim, answered: Answered) => {
    const held = heldAfterChange(answered);
    if (held !== undefined) setWaitingFor({ at: held, reloading: "after-change" });
    props.onChanged(claim, answered);
  };
  const onConflict = (at: number) => setWaitingFor({ at, reloading: "after-conflict" });
  // The answer gives back only the condition, so the claim loads again through the page's own path, and every change
  // waits for it: its count, Approve and the history follow.
  const onConditionChanged = (answered: Answered) => {
    setWaitingFor(waitAfterConditionChange(answered));
    props.onReload();
  };
  return (
    <SectionStack
      {...props}
      busy={busy || reloading !== undefined}
      reloading={reloading}
      onBusy={setBusy}
      onConflict={onConflict}
      onConditionChanged={onConditionChanged}
      onChanged={onChanged}
      uploads={uploads}
      onUploaded={() => setUploads((count) => count + 1)}
    />
  );
}

/** After a confirmed change of a condition, every change waits from the answer's generation until the claim loaded again arrives. */
export const waitAfterConditionChange = ({ at }: Answered): { at: number; reloading: Reloading } => ({ at, reloading: "after-change" });

/**
 * A change the API confirmed while something newer changed the screen, as a session check that loaded the claim again:
 * the page loads the claim once more, and every change waits for that, from the answer's generation, as after a 409.
 */
export const heldAfterChange = ({ at, current }: Answered): number | undefined => (current ? undefined : at);

/** The claim shown, with the organisation and claim it belongs to. */
export type ShownClaim = { key: string; outcome: Outcome<Claim>; /** The load generation it started at. */ startedAt?: number };

/**
 * What a load of the claim shows. With `keepOnFailure`, as when the page is seen again, a load that fails while the
 * same claim is shown keeps it, so a draft note is not lost. After someone decided first it is false: the open claim
 * shown is known to be out of date. Any other answer, a decision made elsewhere included, replaces it.
 */
export function afterLoad(shown: ShownClaim | undefined, key: string, loaded: Outcome<Claim>, keepOnFailure: boolean, startedAt?: number): ShownClaim {
  if (keepOnFailure && loaded.kind === "failed" && shown?.key === key && shown.outcome.kind === "loaded") return shown;
  return { key, outcome: loaded, startedAt };
}

/**
 * The loads of one claim page. The generation counts the newest thing that can change the screen: every load, every
 * attempt to change the claim and every answer to one. So a load still on its way when an attempt starts or an answer
 * comes is stale, and an answer is shown only when nothing else happened since its attempt. A load asked for after
 * someone changed the claim first must not keep the old claim.
 */
export function createClaimLoads() {
  let generation = 0;
  let afterConflict = false;
  return {
    begin() {
      generation += 1;
      const started = generation;
      return { started, isCurrent: () => started === generation, keepOnFailure: !afterConflict };
    },
    /** A load that was not cancelled came back, whatever it brought. */
    settled(): void {
      afterConflict = false;
    },
    /** An attempt to change the claim starts: the new generation. */
    attempt(): number {
      generation += 1;
      return generation;
    },
    /**
     * The answer to an attempt came, whatever it is: whether nothing changed the screen since the attempt, and the new
     * generation, at which a claim it gave back counts as loaded.
     */
    answered(attemptGeneration: number): Answered {
      const current = generation === attemptGeneration;
      generation += 1;
      return { at: generation, current };
    },
    conflict(): void {
      afterConflict = true;
    },
  };
}

/** The key of a claim's sections: the same for every load of one claim, so its draft note stays across them. */
export const sectionsKey = (organisationId: number, claimId: number) => `${organisationId} ${claimId}`;

/** A draft decision note, with the key of the claim it was written for and the version of the details it stands on. */
export type DraftNote = { key: string; note: string; version: number | undefined };

/**
 * The draft of this claim, or a new one, empty, on the version of the details first shown. Only one written for this
 * claim, so a note never moves to another claim.
 */
export const draftFor = (draft: DraftNote | undefined, key: string, claim: Pick<Claim, "detailsVersion">): DraftNote =>
  draft?.key === key ? draft : { key, note: "", version: claim.detailsVersion };

/** `confirmedBy` changes each time the session confirms the same person again; the claim is then loaded again. */
function ClaimDetail({ organisation, id, pending, confirmedBy }: { organisation: Organisation; id: number | undefined; pending: boolean; confirmedBy: Session }) {
  const key = `${organisation.id} ${id ?? ""}`;
  const [shown, setShown] = useState<ShownClaim>();
  const [draft, setDraft] = useState<DraftNote>();
  // The staff note being written, kept here as the decision note is, so it stays while the sections are gone.
  const [noteDraft, setNoteDraft] = useState<StaffNoteDraft>();
  // Counts the times the claim is asked for again, as after someone else decided it first, or a "Try again".
  const [reloads, setReloads] = useState(0);
  const [loads] = useState(createClaimLoads);
  const outcome = id === undefined ? { kind: "not-found" as const } : shown?.key === key ? shown.outcome : "loading";

  useEffect(() => {
    if (id === undefined) return;
    const controller = new AbortController();
    const load = loads.begin();
    void loadClaim(organisation.id, id, controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      loads.settled();
      if (load.isCurrent()) setShown((current) => afterLoad(current, key, loaded, load.keepOnFailure, load.started));
    });
    return () => controller.abort();
  }, [organisation.id, id, key, reloads, confirmedBy, loads]);

  const reload = () => setReloads((count) => count + 1);
  const loaded = outcome !== "loading" && outcome.kind === "loaded" ? outcome.value : undefined;
  // Followed during the render: the draft of a claim starts on the version of the details first shown.
  const current = loaded === undefined ? undefined : draftFor(draft, sectionsKey(organisation.id, loaded.id), loaded);
  if (current !== undefined && current !== draft) setDraft(current);

  return (
    <>
      <ClaimDetails outcome={outcome} onRetry={reload} />
      {outcome !== "loading" && outcome.kind === "loaded" && current !== undefined && (
        // One key for both sections, so another claim starts them afresh.
        <ClaimSections
          key={sectionsKey(organisation.id, outcome.value.id)}
          note={current.note}
          onNote={(note) => setDraft({ ...current, note })}
          seenVersion={current.version}
          onSeenVersion={(version) => setDraft({ ...current, version })}
          organisationId={organisation.id}
          claim={outcome.value}
          loadedAt={shown?.startedAt ?? 0}
          pending={pending}
          canDecide={allows(confirmedBy, "claims.decide")}
          ownClaim={isOwnClaim(confirmedBy, outcome.value)}
          canUpload={allows(confirmedBy, "documents.upload")}
          canOwn={allows(confirmedBy, "claims.own")}
          canAssign={allows(confirmedBy, "claims.assign")}
          canEdit={allows(confirmedBy, "claims.edit")}
          canStage={allows(confirmedBy, "claims.stage")}
          canClose={allows(confirmedBy, "claims.close")}
          canManage={allows(confirmedBy, "conditions.manage")}
          canClear={allows(confirmedBy, "conditions.clear")}
          canWaive={allows(confirmedBy, "conditions.waive")}
          canAddNotes={allows(confirmedBy, "notes.add")}
          noteDraft={noteDraftFor(noteDraft, sectionsKey(organisation.id, outcome.value.id))}
          onNoteDraft={(next) => setNoteDraft({ key: sectionsKey(organisation.id, outcome.value.id), ...next })}
          personId={confirmedBy.kind === "signed-in" ? confirmedBy.personId : undefined}
          onAttempt={() => loads.attempt()}
          onAnswered={(attemptAt) => loads.answered(attemptAt)}
          onChanged={(claim, { at, current }) => {
            if (current) return setShown({ key, outcome: { kind: "loaded", value: claim }, startedAt: at });
            // Something else changed the screen meanwhile, so this answer may be older than what is shown.
            loads.conflict();
            reload();
          }}
          onReload={() => {
            loads.conflict();
            reload();
          }}
        />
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
      <ClaimsGate session={session}>{(organisation, confirmedBy, pending) => <ClaimDetail organisation={organisation} id={id} pending={pending} confirmedBy={confirmedBy} />}</ClaimsGate>
    </>
  );
}
