import { type ChangeEvent, Fragment, type ReactNode, useState } from "react";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { DescriptionDetails, DescriptionList, DescriptionTerm } from "./components/description-list";
import { Description as FieldHint, ErrorMessage, Field, FieldGroup, Label } from "./components/fieldset";
import { Subheading } from "./components/heading";
import { Input } from "./components/input";
import { Select } from "./components/select";
import { Text } from "./components/text";
import {
  CAUSES,
  causeLabel,
  changedFacts,
  DECIDED_BEFORE_SIGN_IN,
  deadlineText,
  type DetailsDraft,
  type DetailsErrors,
  detailsMessage,
  type DetailsResult,
  detailsResultAfterLoad,
  draftFrom,
  editsDetails,
  followDetailsDraft,
  type IncidentValues,
  NOT_RECORDED,
  PLACE_LIMIT,
  saveDetails,
  statusColor,
  todayInUtc,
  UNASSIGNED,
  UNKNOWN_OWNER,
} from "./claim-file";
import { type Claim, isUndecided } from "./claims";
import { money } from "./money";
import { type Answered, type Reloading, settleAnswer } from "./owner-section";
import { stageColor, stageLabel } from "./stages";

type Row = [string, ReactNode];

/** A recorded value, or "Not recorded" for none. */
const recorded = <T,>(value: T | null, show: (value: T) => ReactNode): ReactNode => (value === null ? NOT_RECORDED : show(value));

/** A row only when an older API did not leave the value out. */
const rowIf = <T,>(term: string, value: T | undefined, show: (value: T) => ReactNode): Row[] => (value === undefined ? [] : [[term, show(value)]]);

function Group({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <section className="mt-8">
      <Subheading>{title}</Subheading>
      <DescriptionList className="mt-4">
        {rows.map(([term, details]) => (
          <Fragment key={term}>
            <DescriptionTerm>{term}</DescriptionTerm>
            <DescriptionDetails>{details}</DescriptionDetails>
          </Fragment>
        ))}
      </DescriptionList>
    </section>
  );
}

const wrapped = (text: string) => <span className="whitespace-pre-wrap wrap-anywhere">{text}</span>;

/** The facts of a claim in three groups: the incident, the policy with its cover, and its handling. Without state. */
export function ClaimFacts({ claim, today }: { claim: Claim; today: string }) {
  const incident: Row[] = [
    ["What happened", wrapped(claim.description)],
    ...rowIf("Date of the incident", claim.incidentOn, (day) => recorded(day, (value) => value)),
    ...rowIf("Where", claim.incidentPlace, (place) => recorded(place, wrapped)),
    ...rowIf("Cause", claim.cause, (cause) => recorded(cause, causeLabel)),
    ["Amount claimed", money(claim.amountCents)],
    ["Reported", claim.reportedOn],
    ["Reported through", claim.channel],
  ];
  const policy: Row[] = [
    ["Policy", claim.policyNumber],
    ["Product", claim.product],
    ["Holder", claim.holderName],
    ...rowIf("Cover limit", claim.coverLimitCents, (cents) => recorded(cents, money)),
    ...rowIf("Deductible", claim.deductibleCents, (cents) => recorded(cents, money)),
  ];
  const undecided = isUndecided(claim);
  const handling: Row[] = [
    ["Status", <Badge color={statusColor[claim.status] ?? "zinc"}>{claim.status}</Badge>],
    // An older API names no stage, so the row is left out.
    ...rowIf("Stage", claim.stage, (stage) => <Badge color={stageColor(stage)}>{stageLabel(stage)}</Badge>),
    // An older API names no filer, so the row is left out rather than guessed.
    ...rowIf("Filed by", claim.filedBy, (name) => name ?? NOT_RECORDED),
    // An older API names no owner, so both rows are left out.
    ...rowIf("Owner", claim.ownerId === undefined ? undefined : claim.owner, (name) => name ?? UNASSIGNED),
    // A change that names nobody still has its day.
    ...(claim.ownerId === undefined || claim.assignedOn === undefined || claim.assignedOn === null
      ? []
      : [["Owner changed", `${claim.assignedBy ?? UNKNOWN_OWNER} on ${claim.assignedOn}`] satisfies Row]),
    // Done once the claim has an owner, or a decision.
    ...rowIf("Assign by", claim.assignBy, (day) => deadlineText(day, claim.ownerId !== null && claim.ownerId !== undefined, today)),
    ...rowIf("Decide by", claim.decideBy, (day) => deadlineText(day, !undecided, today)),
    // The status says whether it was decided; an old decision may have no day.
    ["Decided", undecided ? "Not yet" : (claim.decidedOn ?? NOT_RECORDED)],
  ];
  // An older API names nobody, so the row is left out rather than guessed.
  if (!undecided && claim.decidedBy !== undefined) handling.push(["Decided by", claim.decidedBy ?? DECIDED_BEFORE_SIGN_IN]);
  if (claim.decisionNote) handling.push(["Decision note", wrapped(claim.decisionNote)]);
  return (
    <>
      <Group title="Incident" rows={incident} />
      <Group title="Policy and cover" rows={policy} />
      <Group title="Handling" rows={handling} />
    </>
  );
}

/**
 * The day, place and cause of a loss. The filing form needs all three; the editor shows what is recorded. No maximum
 * length on the place: the browser would cut a long paste without saying so.
 */
export function IncidentFields({
  values,
  errors,
  today,
  required,
  disabled = false,
  onChange,
}: {
  /** Controlled values, or nothing for a form the browser keeps, as the filing form. */
  values?: IncidentValues | undefined;
  errors: DetailsErrors;
  today: string;
  required: boolean;
  /** While a save is on its way, nothing in it may change. */
  disabled?: boolean;
  onChange?: ((values: IncidentValues) => void) | undefined;
}) {
  // Bound to the values when there are any; else the browser keeps what is typed.
  const bind = (field: keyof IncidentValues) =>
    values === undefined
      ? {}
      : { value: values[field], onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => onChange?.({ ...values, [field]: event.target.value }) };
  return (
    <>
      <Field>
        <Label>Date of the incident</Label>
        <Input type="date" name="incidentOn" max={today} required={required} disabled={disabled} invalid={errors.incidentOn !== undefined} {...bind("incidentOn")} />
        {errors.incidentOn && <ErrorMessage>{errors.incidentOn}</ErrorMessage>}
      </Field>
      <Field>
        <Label>Where it happened</Label>
        <FieldHint>Up to {PLACE_LIMIT} characters.</FieldHint>
        <Input name="incidentPlace" required={required} disabled={disabled} invalid={errors.incidentPlace !== undefined} {...bind("incidentPlace")} />
        {errors.incidentPlace && <ErrorMessage>{errors.incidentPlace}</ErrorMessage>}
      </Field>
      <Field>
        <Label>Cause</Label>
        <Select name="cause" required={required} disabled={disabled} invalid={errors.cause !== undefined} {...(values === undefined ? { defaultValue: "" } : bind("cause"))}>
          <option value="" disabled={required}>
            Choose a cause
          </option>
          {CAUSES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
          {/* A cause written by a newer API stays a choice, so the form never changes it without a word. */}
          {values !== undefined && values.cause !== "" && !CAUSES.some(([value]) => value === values.cause) && <option value={values.cause}>{causeLabel(values.cause)}</option>}
        </Select>
        {errors.cause && <ErrorMessage>{errors.cause}</ErrorMessage>}
      </Field>
    </>
  );
}

export type DetailsAreaProps = {
  /** The message of the last save, if any. Shown also when nothing can be edited any more. */
  message: string | undefined;
  /** Whether the "Edit" button and the form may show. */
  editable: boolean;
  /** The open form, or nothing. */
  draft: DetailsDraft | undefined;
  errors: DetailsErrors;
  today: string;
  sending: boolean;
  /** Something on the page is sending or loading again, so nothing may start. */
  busy: boolean;
  onEdit: () => void;
  onDraft: (values: IncidentValues) => void;
  onSave: () => void;
  onCancel: () => void;
};

/** The incident details: their message, the button and the form. Without state, so a test can draw it. */
export function DetailsArea({ message, editable, draft, errors, today, sending, busy, onEdit, onDraft, onSave, onCancel }: DetailsAreaProps) {
  if (!editable && message === undefined) return null;
  return (
    <section className="mt-10">
      <Subheading>Incident details</Subheading>
      {editable && draft === undefined && (
        <div className="mt-6">
          <Button outline disabled={busy} onClick={onEdit}>
            Edit
          </Button>
        </div>
      )}
      {editable && draft !== undefined && (
        <form
          className="mt-6 max-w-xl"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <FieldGroup>
            <IncidentFields values={draft} errors={errors} today={today} required={false} disabled={sending} onChange={onDraft} />
          </FieldGroup>
          {errors.form && (
            <Text role="alert" className="mt-4">
              {errors.form}
            </Text>
          )}
          <div className="mt-6 flex gap-4">
            <Button type="submit" disabled={busy}>
              {sending ? "Saving…" : "Save"}
            </Button>
            {!sending && (
              <Button plain onClick={onCancel}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
      {message && (
        <Text role="alert" className="mt-4">
          {message}
        </Text>
      )}
    </section>
  );
}

/** After these, the button stays away until the page is loaded anew. */
const ENDS = new Set<DetailsResult["kind"]>(["not-available", "signed-out"]);

export type DetailsSectionProps = {
  organisationId: number;
  claim: Claim;
  /** The load generation at which the claim shown started loading. */
  loadedAt: number;
  canEdit: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onAttempt: () => number;
  onAnswered: (attemptAt: number) => Answered;
  onChanged: (claim: Claim, answered: Answered) => void;
  onReload: () => void;
  /** A correction was saved, from this version of the details to that one. */
  onSaved?: ((before: number, after: number | undefined) => void) | undefined;
  /** The claim is being loaded again, and why; every change waits for it. */
  reloading?: Reloading | undefined;
  onConflict?: ((answeredAt: number) => void) | undefined;
  /** The moment of today, for the checks of the day and the state of the deadlines. */
  now?: () => Date;
};

/**
 * Corrects the incident details of a claim. One change at a time with the other sections. After someone came first,
 * the form closes and its draft is dropped: the person edits again on the newest values.
 */
export function DetailsSection({
  organisationId,
  claim,
  loadedAt,
  canEdit,
  busy,
  onBusy,
  onAttempt,
  onAnswered,
  onChanged,
  onReload,
  onSaved,
  reloading,
  onConflict,
  now = () => new Date(),
}: DetailsSectionProps) {
  const [draft, setDraft] = useState<DetailsDraft>();
  const [errors, setErrors] = useState<DetailsErrors>({});
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<DetailsResult>();
  const [answeredAt, setAnsweredAt] = useState(0);
  const [loaded, setLoaded] = useState(claim);
  // Followed during the render, as the other sections follow a fresh claim: a draft of another version closes.
  const followed = followDetailsDraft(draft, claim);
  if (followed !== draft) {
    setDraft(followed);
    setErrors({});
  }
  if (loaded !== claim) {
    setLoaded(claim);
    setResult(detailsResultAfterLoad(result, loadedAt, answeredAt));
  }

  const today = todayInUtc(now());
  const ended = result !== undefined && ENDS.has(result.kind);
  const editable = editsDetails(claim, canEdit) && !ended;

  const onSave = () => {
    if (busy || followed === undefined) return;
    const checked = changedFacts(claim, followed, today);
    if (checked.kind === "unchanged") return setErrors({ form: "Nothing has changed." });
    if (checked.kind === "invalid") return setErrors(checked.errors);
    setErrors({});
    const at = onAttempt();
    setAnsweredAt(at);
    setSending(true);
    setResult(undefined);
    onBusy(true);
    void saveDetails(organisationId, claim.id, followed.version, checked.change).then((answer) => {
      const answered = onAnswered(at);
      setAnsweredAt(answered.at);
      setSending(false);
      setResult(answer);
      const conflict = answer.kind === "details-changed" || answer.kind === "already-decided";
      if (conflict || answer.kind === "saved") setDraft(undefined);
      if (answer.kind === "invalid") setErrors(answer.errors);
      settleAnswer(conflict, answered, { onBusy, onConflict, onReload });
      if (answer.kind === "saved") {
        onSaved?.(followed.version, answer.claim.detailsVersion);
        onChanged(answer.claim, answered);
      }
    });
  };

  return (
    <DetailsArea
      message={detailsMessage(result, reloading === undefined)}
      editable={editable}
      draft={editable ? followed : undefined}
      errors={errors}
      today={today}
      sending={sending}
      busy={busy}
      onEdit={() => {
        setResult(undefined);
        setErrors({});
        setDraft(draftFrom(claim));
      }}
      onDraft={(values) => {
        if (followed !== undefined) setDraft({ ...followed, ...values });
      }}
      onSave={onSave}
      onCancel={() => {
        setDraft(undefined);
        setErrors({});
      }}
    />
  );
}
