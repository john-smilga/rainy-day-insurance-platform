import { type FormEvent, useEffect, useState } from "react";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { Checkbox, CheckboxField } from "./components/checkbox";
import { Description as FieldHint, ErrorMessage, Field, FieldGroup, Label } from "./components/fieldset";
import { Heading } from "./components/heading";
import { Input } from "./components/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text } from "./components/text";
import { Textarea } from "./components/textarea";
import { ClaimsGate, SignInLink } from "./claims-pages";
import {
  addTemplate,
  changeTemplate,
  checkTemplate,
  type ConditionTemplate,
  DUE_IN_DAYS_LIMIT,
  inputOf,
  type TemplateErrors,
  type TemplateInput,
  type TemplateList,
  type TemplateResult,
  templateChangeOf,
  loadTemplates,
} from "./condition-library";
import { REASON_LIMIT, TITLE_LIMIT } from "./conditions";
import { allows } from "./permissions";
import type { Organisation, Session } from "./session";

export const LIBRARY_INTRO = "Standard conditions your team can add to a claim. Changes here never change conditions already on a claim.";
export const LIBRARY_READ_ONLY = "Your role cannot change the library.";
export const LIBRARY_NOT_AVAILABLE_YET = "The condition library is not available yet.";
export const LIBRARY_FAILED = "The library cannot be loaded right now.";
export const TEMPLATE_CHANGED_WHILE_EDITING = "This entry changed while you were editing. Check it, then try again.";
export const TEMPLATE_CHANGED = "Someone changed this entry first. It now shows as it is.";
export const TEMPLATE_CHANGED_NOT_SHOWN = "Someone changed this entry first.";
export const LIBRARY_RELOADING = "Loading the library as it is now…";
export const LIBRARY_NOT_RELOADED = "The library as it is now cannot be loaded right now.";
export const LIBRARY_NOT_AVAILABLE = "The condition library is not available right now.";
export const LIBRARY_UNCONFIRMED = "We could not confirm the change. Reload the page to see whether it was made.";

/** The form open on the page: a new entry, or an edit of one entry tied to the version it was opened on. */
export type LibraryForm = { kind: "add"; input: TemplateInput; errors: TemplateErrors } | { kind: "edit"; id: number; version: number; input: TemplateInput; errors: TemplateErrors };

export const EMPTY_INPUT: TemplateInput = { title: "", reason: "", blocking: true, dueInDays: "" };

/** The form once the list was loaded again: an edit of an entry that changed or went is closed. */
export function libraryFormAfterList(form: LibraryForm | undefined, templates: readonly ConditionTemplate[]): { form: LibraryForm | undefined; stale: boolean } {
  if (form === undefined || form.kind === "add") return { form, stale: false };
  const now = templates.find((template) => template.id === form.id);
  return now !== undefined && now.version === form.version ? { form, stale: false } : { form: undefined, stale: true };
}

/** The changes an edit would send, or none when it does not check or nothing differs. */
export function editChange(template: ConditionTemplate, input: TemplateInput) {
  const checked = checkTemplate(input);
  return checked.ok ? templateChangeOf(template, checked.template) : {};
}

/**
 * Whether Save of an edit is off: only for input that checks and changes nothing. Input that does not check keeps it
 * on, so a click shows each error next to its field.
 */
export function saveOff(template: ConditionTemplate, input: TemplateInput): boolean {
  const checked = checkTemplate(input);
  return checked.ok && Object.keys(templateChangeOf(template, checked.template)).length === 0;
}

/** The list with an entry the API gave back put in its place, or added at the end. */
export function withTemplate(templates: readonly ConditionTemplate[], changed: ConditionTemplate): ConditionTemplate[] {
  return templates.some((template) => template.id === changed.id) ? templates.map((template) => (template.id === changed.id ? changed : template)) : [...templates, changed];
}

/**
 * Whether the list shown is the library as it is now: "loading" while it loads again after a write, "failed" when that
 * load failed. Until it is "fresh", nothing in the list can be changed.
 */
export type Freshness = "fresh" | "loading" | "failed";

/** The message after a write to the library, if any. That the entry shows as it is now is said only once it does. */
export function libraryMessage(result: TemplateResult | undefined, freshness: Freshness = "fresh"): string | undefined {
  if (result === undefined || result.kind === "changed") return undefined;
  if (result.kind === "template-changed") return freshness === "fresh" ? TEMPLATE_CHANGED : TEMPLATE_CHANGED_NOT_SHOWN;
  if (result.kind === "refused") return result.message;
  if (result.kind === "not-available") return LIBRARY_NOT_AVAILABLE;
  if (result.kind === "signed-out") return "Sign in again to change the library.";
  return LIBRARY_UNCONFIRMED;
}

const dueWords = (days: number | null) => (days === null ? "No due date" : days === 1 ? "Due in 1 day" : `Due in ${days} days`);

const FIELDS = ["title", "reason", "blocking", "dueInDays"];

function TemplateFields({ form, busy, errorOf, onForm }: { form: LibraryForm; busy: boolean; errorOf: (field: keyof TemplateErrors | "blocking") => string | undefined; onForm: (form: LibraryForm) => void }) {
  const set = (input: Partial<TemplateInput>) => onForm({ ...form, input: { ...form.input, ...input } });
  return (
    <FieldGroup>
      <Field disabled={busy}>
        <Label>Title</Label>
        <FieldHint>Up to {TITLE_LIMIT} characters.</FieldHint>
        <Input name="title" value={form.input.title} invalid={errorOf("title") !== undefined} onChange={(event) => set({ title: event.target.value })} />
        {errorOf("title") && <ErrorMessage>{errorOf("title")}</ErrorMessage>}
      </Field>
      <Field disabled={busy}>
        <Label>Reason</Label>
        <FieldHint>Why it is needed. Up to {REASON_LIMIT.toLocaleString("en-US")} characters.</FieldHint>
        <Textarea name="reason" rows={3} value={form.input.reason} invalid={errorOf("reason") !== undefined} onChange={(event) => set({ reason: event.target.value })} />
        {errorOf("reason") && <ErrorMessage>{errorOf("reason")}</ErrorMessage>}
      </Field>
      <CheckboxField disabled={busy}>
        <Checkbox name="blocking" checked={form.input.blocking} onChange={(blocking) => set({ blocking })} />
        <Label>Blocking</Label>
        <FieldHint>A claim cannot be approved until the condition is cleared or waived.</FieldHint>
      </CheckboxField>
      {errorOf("blocking") && <ErrorMessage>{errorOf("blocking")}</ErrorMessage>}
      <Field disabled={busy}>
        <Label>Due in days</Label>
        <FieldHint>Optional. From 1 to {DUE_IN_DAYS_LIMIT}, counted from the day the condition is added.</FieldHint>
        <Input name="dueInDays" inputMode="numeric" value={form.input.dueInDays} invalid={errorOf("dueInDays") !== undefined} onChange={(event) => set({ dueInDays: event.target.value })} />
        {errorOf("dueInDays") && <ErrorMessage>{errorOf("dueInDays")}</ErrorMessage>}
      </Field>
    </FieldGroup>
  );
}

export type LibraryAreaProps = {
  list: TemplateList | "loading";
  canManage: boolean;
  form: LibraryForm | undefined;
  /** The open edit closed because its entry changed while it was being edited. */
  stale: boolean;
  /** What is sending: "add", or the id of an entry. */
  sending: "add" | number | undefined;
  busy: boolean;
  result: TemplateResult | undefined;
  /** Whether the list shown is the library as it is now. */
  freshness?: Freshness;
  onForm: (form: LibraryForm | undefined) => void;
  onSubmit: () => void;
  onToggle: (template: ConditionTemplate) => void;
  onRetry?: () => void;
};

/** The library: its table, the buttons the person may use, the form and what came of a write. Without state. */
export function LibraryArea({ list, canManage, form, stale, sending, busy, result, freshness = "fresh", onForm, onSubmit, onToggle, onRetry }: LibraryAreaProps) {
  const retry = onRetry && (
    <div className="mt-4">
      <Button outline disabled={busy || freshness === "loading"} onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
  if (list === "loading") return <Text className="mt-4">Loading…</Text>;
  if (list.kind === "signed-out") return <SignInLink what="the condition library" />;
  if (list.kind === "not-available") return <Text className="mt-4">{LIBRARY_NOT_AVAILABLE_YET}</Text>;
  if (list.kind === "failed") {
    return (
      <>
        <Text className="mt-4">{LIBRARY_FAILED}</Text>
        {retry}
      </>
    );
  }
  // An out-of-date list is shown, but nothing in it can be changed until the library as it is now arrives.
  const locked = busy || freshness !== "fresh";
  const shownForm = canManage ? form : undefined;
  const fieldError = result?.kind === "refused" && result.field !== undefined && shownForm !== undefined && FIELDS.includes(result.field) ? result : undefined;
  const errorOf = (field: string) => (shownForm?.errors[field as keyof TemplateErrors] ?? (fieldError?.field === field ? fieldError.message : undefined));
  const message = fieldError === undefined ? libraryMessage(result, freshness) : undefined;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
  const formOf = (open: LibraryForm, template?: ConditionTemplate) => (
    <form className="mt-4 max-w-xl" noValidate onSubmit={submit}>
      <TemplateFields form={open} busy={locked} errorOf={errorOf} onForm={onForm} />
      <div className="mt-6 flex gap-2">
        <Button type="submit" disabled={locked || (template !== undefined && saveOff(template, open.input))}>
          {open.kind === "add" ? (sending === "add" ? "Adding…" : "Add to the library") : sending === open.id ? "Saving…" : "Save"}
        </Button>
        <Button plain disabled={busy} onClick={() => onForm(undefined)}>
          Cancel
        </Button>
      </div>
    </form>
  );

  return (
    <>
      {!canManage && <Text className="mt-4">{LIBRARY_READ_ONLY}</Text>}
      {list.templates.length > 0 && (
        <Table className="mt-6">
          <TableHead>
            <TableRow>
              <TableHeader>Condition</TableHeader>
              <TableHeader>Kind</TableHeader>
              <TableHeader>Due</TableHeader>
              <TableHeader>State</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.templates.map((template) => {
              const open = shownForm?.kind === "edit" && shownForm.id === template.id ? shownForm : undefined;
              return (
                <TableRow key={template.id}>
                  <TableCell className="whitespace-normal">
                    <span className="font-medium wrap-anywhere">{template.title}</span>
                    <Text className="text-sm/5 whitespace-pre-wrap wrap-anywhere">{template.reason}</Text>
                    {canManage && open === undefined && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button outline disabled={locked} onClick={() => onForm({ kind: "edit", id: template.id, version: template.version, input: inputOf(template), errors: {} })}>
                          Edit
                        </Button>
                        <Button plain disabled={locked} onClick={() => onToggle(template)}>
                          {sending === template.id ? "Saving…" : template.active ? "Turn off" : "Turn on"}
                        </Button>
                      </div>
                    )}
                    {open && formOf(open, template)}
                  </TableCell>
                  <TableCell>{template.blocking ? <Badge color="red">Blocking</Badge> : <Badge color="zinc">Not blocking</Badge>}</TableCell>
                  <TableCell>{dueWords(template.dueInDays)}</TableCell>
                  <TableCell>{template.active ? <Badge color="green">Active</Badge> : <Badge color="zinc">Turned off</Badge>}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {list.templates.length === 0 && <Text className="mt-4">The library has no conditions yet.</Text>}
      {canManage && shownForm?.kind !== "add" && (
        <div className="mt-6">
          <Button outline disabled={locked} onClick={() => onForm({ kind: "add", input: EMPTY_INPUT, errors: {} })}>
            Add a condition to the library
          </Button>
        </div>
      )}
      {shownForm?.kind === "add" && formOf(shownForm)}
      {freshness === "loading" && <Text className="mt-4">{LIBRARY_RELOADING}</Text>}
      {freshness === "failed" && (
        <>
          <Text role="alert" className="mt-4">
            {LIBRARY_NOT_RELOADED}
          </Text>
          {retry}
        </>
      )}
      {stale && (
        <Text role="alert" className="mt-4">
          {TEMPLATE_CHANGED_WHILE_EDITING}
        </Text>
      )}
      {message && (
        <Text role="alert" className="mt-4">
          {message}
        </Text>
      )}
    </>
  );
}

/** Loads the library and sends the writes, one at a time. */
function Library({ organisation, confirmedBy, pending }: { organisation: Organisation; confirmedBy: Session; pending: boolean }) {
  const [list, setList] = useState<TemplateList | "loading">("loading");
  const [loads, setLoads] = useState(0);
  const [freshness, setFreshness] = useState<Freshness>("fresh");
  const [form, setForm] = useState<LibraryForm>();
  const [stale, setStale] = useState(false);
  const [sending, setSending] = useState<"add" | number>();
  const [result, setResult] = useState<TemplateResult>();
  const [seenList, setSeenList] = useState(list);
  // A list loaded again closes an edit of an entry that changed meanwhile, so an old draft never goes out.
  if (seenList !== list) {
    setSeenList(list);
    const after = list !== "loading" && list.kind === "loaded" ? libraryFormAfterList(form, list.templates) : undefined;
    if (after?.stale === true) {
      setForm(undefined);
      setStale(true);
    }
  }
  const canManage = allows(confirmedBy, "library.manage");
  const busy = pending || sending !== undefined;

  useEffect(() => {
    const controller = new AbortController();
    void loadTemplates(organisation.id, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      // A failed load again keeps the list shown, marked out of date.
      setFreshness(outcome.kind === "failed" ? "failed" : "fresh");
      setList((current) => (outcome.kind === "failed" && current !== "loading" && current.kind === "loaded" ? current : outcome));
    });
    return () => controller.abort();
  }, [organisation.id, loads]);

  const reload = () => {
    setFreshness("loading");
    setLoads((count) => count + 1);
  };

  const send = (what: "add" | number, write: () => Promise<TemplateResult>) => {
    if (busy || freshness !== "fresh") return;
    setSending(what);
    setStale(false);
    setResult(undefined);
    void write().then((answer) => {
      setSending(undefined);
      setResult(answer);
      if (answer.kind === "changed") {
        setForm(undefined);
        // The entry as the API gave it shows at once; the list then loads again for its order and anyone else's changes.
        setList((current) => (current !== "loading" && current.kind === "loaded" ? { ...current, templates: withTemplate(current.templates, answer.template) } : current));
      }
      // Someone came first: the edit at the old version goes, and the list loads the entry as it is now.
      if (answer.kind === "template-changed") setForm((current) => (current?.kind === "edit" ? undefined : current));
      if (answer.kind === "changed" || answer.kind === "template-changed") reload();
    });
  };

  const onSubmit = () => {
    if (form === undefined) return;
    const checked = checkTemplate(form.input);
    if (!checked.ok) return setForm({ ...form, errors: checked.errors });
    if (form.kind === "add") return send("add", () => addTemplate(organisation.id, checked.template));
    const template = list !== "loading" && list.kind === "loaded" ? list.templates.find((item) => item.id === form.id) : undefined;
    if (template === undefined) return;
    const change = templateChangeOf(template, checked.template);
    if (Object.keys(change).length === 0) return;
    send(form.id, () => changeTemplate(organisation.id, { id: form.id, version: form.version }, change));
  };

  return (
    <LibraryArea
      list={list}
      canManage={canManage}
      form={form}
      stale={stale}
      sending={sending}
      busy={busy}
      result={result}
      freshness={freshness}
      onRetry={reload}
      onForm={(next) => {
        setStale(false);
        // A refusal says nothing more once its input is edited, and no message outlives the form it was about.
        if (result?.kind === "refused" || next?.kind !== form?.kind) setResult(undefined);
        setForm(next === undefined ? undefined : { ...next, errors: {} });
      }}
      onSubmit={onSubmit}
      onToggle={(template) => {
        setForm(undefined);
        send(template.id, () => changeTemplate(organisation.id, template, { active: !template.active }));
      }}
    />
  );
}

/** The organisation's condition library: everyone in it reads it, managers and admins change it. */
export function ConditionLibraryPage({ session }: { session: Session | "loading" }) {
  return (
    <>
      <Heading>Condition library</Heading>
      <Text className="mt-2">{LIBRARY_INTRO}</Text>
      <ClaimsGate session={session}>{(organisation, confirmedBy, pending) => <Library organisation={organisation} confirmedBy={confirmedBy} pending={pending} />}</ClaimsGate>
    </>
  );
}
