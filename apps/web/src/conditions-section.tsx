import { type FormEvent, useEffect, useState } from "react";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { Checkbox, CheckboxField } from "./components/checkbox";
import { Description as FieldHint, ErrorMessage, Field, FieldGroup, Label } from "./components/fieldset";
import { Subheading } from "./components/heading";
import { Input } from "./components/input";
import { Select } from "./components/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text } from "./components/text";
import { Textarea } from "./components/textarea";
import { todayInUtc } from "./claim-file";
import { type Claim, isUndecided } from "./claims";
import { type ConditionTemplate, dueOnFor, loadTemplates, type TemplateList } from "./condition-library";
import {
  addCondition,
  changeCondition,
  changeOf,
  checkCondition,
  type Condition,
  type ConditionErrors,
  type ConditionInput,
  type ConditionList,
  conditionMessage,
  type ConditionMove,
  type ConditionOwner,
  type ConditionPermission,
  type ConditionResult,
  conditionResultAfterLoad,
  conditionStatusColor,
  conditionStatusLabel,
  dueError,
  isConditionStatus,
  isOverdue,
  linkDocument,
  type LinkedDocument,
  loadConditions,
  moveCondition,
  movesFor,
  type NewCondition,
  REASON_LIMIT,
  TITLE_LIMIT,
  unlinkDocument,
  waiveNoteError,
} from "./conditions";
import { type ClaimDocument, type DocumentList, fileSize, loadDocuments } from "./documents";
import { exactTime } from "./history";
import { type Answered, optionValue, ownerFromOption, ownerLabel, type Reloading, reloadingMessage, settleAnswer } from "./owner-section";

export const CONDITIONS_NOT_AVAILABLE_YET = "Conditions are not available yet.";
export const CONDITIONS_FAILED = "The conditions cannot be loaded right now.";
export const CONDITIONS_NOT_RELOADED = "The conditions as they are now cannot be loaded right now.";
export const CONDITIONS_OUTDATED = "Loading the conditions as they are now…";
export const CONDITIONS_SIGNED_OUT = "Sign in again to see the conditions.";
export const CONDITIONS_READ_ONLY = "Conditions cannot change after the decision.";
export const CONDITION_CHANGED_WHILE_EDITING = "This condition changed while you were editing. Check it, then try again.";
export const NO_CONDITIONS = "No conditions yet.";
export const NO_EVIDENCE = "No documents linked.";
export const UPLOAD_FIRST = "Upload a document in the Documents section first.";
export const ALL_LINKED = "Every document of this claim is linked to this condition already.";
export const DOCUMENTS_FAILED = "The documents of this claim cannot be loaded right now.";
export const LINK_HINT = "Linking marks an open condition as received. It does not clear it.";
/** When a document was uploaded and its size, which tell apart files of one name, such as "uploaded 20 Dec 2026, 10:00 UTC, 2 KB". */
export const fileDetails = (uploadedAt: string, sizeBytes: number) => `uploaded ${exactTime(uploadedAt)}, ${fileSize(sizeBytes)}`;

/**
 * Whether the documents to link load again: an upload was confirmed on the page since they last did, while a link form is
 * open. A form opened later loads them anyway.
 */
export const asksDocumentsAgain = (form: ConditionForm | undefined, seenUploads: number, uploads: number) => uploads !== seenUploads && form?.kind === "link";

export const ALL_CLEARED = "Every blocking condition is cleared or waived.";

/** The summary of a claim's conditions, by its blocking ones that are open or received. */
export function conditionSummary(conditions: readonly Condition[], openBlocking: number): string {
  if (conditions.length === 0) return NO_CONDITIONS;
  if (openBlocking === 0) return ALL_CLEARED;
  return openBlocking === 1 ? "1 blocking condition open." : `${openBlocking} blocking conditions open.`;
}

/** The words of a move's button. */
const MOVE_WORDS: Record<string, string> = {
  "open received": "Mark received",
  "received open": "Back to open",
  "open cleared": "Clear",
  "received cleared": "Clear",
  "open waived": "Waive…",
  "received waived": "Waive…",
  "cleared open": "Reopen",
  "waived open": "Reopen",
};

export const moveWords = (move: ConditionMove) => MOVE_WORDS[`${move.from} ${move.to}`] ?? `Move to ${conditionStatusLabel(move.to)}`;

/**
 * The add form as typed, with the library entry picked, if any. `libraryOff` hides the library's choice once an API
 * without the library refused an add that named an entry.
 */
export type AddForm = { kind: "add"; errors: ConditionErrors; draft: ConditionInput; templateId: number | null; libraryOff?: boolean };

export const NEW_ADD_FORM: AddForm = { kind: "add", errors: {}, draft: { title: "", reason: "", blocking: true, ownerId: null, dueOn: "" }, templateId: null };

/** The add form after a pick of the library's choice: an entry fills the fields and the due day; "Write my own" empties nothing. */
export function pickTemplate(form: AddForm, template: ConditionTemplate | undefined, today: string): AddForm {
  if (template === undefined) return { ...form, templateId: null };
  const draft = { ...form.draft, title: template.title, reason: template.reason, blocking: template.blocking, dueOn: dueOnFor(template, today) };
  return { ...form, draft, templateId: template.id, errors: {} };
}

/**
 * The add form after an answer about its library entry. The entry is dropped, so the next add never sends it unseen,
 * and everything typed stays. After an API without the library, its choice also hides.
 */
export function addFormAfterAnswer(form: AddForm, answer: ConditionResult): AddForm {
  if (answer.kind === "template-turned-off") return { ...form, templateId: null };
  if (answer.kind === "library-refused") return { ...form, templateId: null, libraryOff: true };
  return form;
}

/** The condition the add form sends, naming its entry only while one is picked. */
export const withTemplate = (condition: NewCondition, templateId: number | null): NewCondition => (templateId === null ? condition : { ...condition, templateId });

/**
 * The form open in the section: the add form, or a change or waiver of one condition, tied to the version and status
 * it was opened on, so a draft never goes out on a condition that changed since.
 */
export type ConditionForm =
  | AddForm
  | { kind: "change"; id: number; version: number; status: string; ownerId: number | null; dueOn: string; error?: string | undefined }
  | { kind: "waive"; id: number; version: number; status: string; note: string; error?: string | undefined }
  | { kind: "link"; id: number; version: number; status: string; documentId: string };

/** The form once the list was loaded again: a change or waiver of a condition that changed or went is closed. */
export function formAfterList(form: ConditionForm | undefined, conditions: readonly Condition[]): { form: ConditionForm | undefined; stale: boolean } {
  if (form === undefined || form.kind === "add") return { form, stale: false };
  const now = conditions.find((condition) => condition.id === form.id);
  if (now !== undefined && now.version === form.version && now.status === form.status) return { form, stale: false };
  return { form: undefined, stale: true };
}

/**
 * Whether documents may be linked to the condition and removed from it: only an API that lists the links, a condition
 * open or received, and a person who may manage conditions.
 */
export const linksAllowed = (condition: Condition, allows: (permission: ConditionPermission) => boolean) =>
  condition.documents !== undefined && (condition.status === "open" || condition.status === "received") && allows("conditions.manage");

/**
 * The documents of the claim that may still be linked to the condition, newest first as the API lists them: "failed"
 * when the list failed or holds a document of another claim.
 */
export function documentChoices(list: DocumentList | undefined, claimId: number, condition: Condition): ClaimDocument[] | "loading" | "failed" {
  if (list === undefined) return "loading";
  if (list.kind !== "loaded" || list.documents.some((document) => document.claimId !== claimId)) return "failed";
  const linked = new Set((condition.documents ?? []).map((document) => document.documentId));
  return list.documents.filter((document) => !linked.has(document.id));
}

/** Whether conditions may change at all: the claim is undecided and the API did not say that conditions went away. */
export function conditionWrites(claim: Claim, result: ConditionResult | undefined): boolean {
  return isUndecided(claim) && !(result !== undefined && ENDS.has(result.kind));
}

/**
 * Whether the open form may still be used: the add form needs the right to manage conditions, a change also a condition
 * still listed, and a waiver a condition the person may still waive from its status. Never when nothing may change.
 */
export function formAllowed(form: ConditionForm | undefined, conditions: readonly Condition[], allows: (permission: ConditionPermission) => boolean, writes: boolean): boolean {
  if (form === undefined) return true;
  if (!writes) return false;
  if (form.kind === "add") return allows("conditions.manage");
  const condition = conditions.find((item) => item.id === form.id);
  if (condition === undefined) return false;
  if (form.kind === "change") return allows("conditions.manage") && isConditionStatus(condition.status);
  if (form.kind === "link") return linksAllowed(condition, allows);
  return movesFor(condition, allows).some((move) => move.needsNote);
}

/** Whether the list is still out of date after a list loaded with the claim of `loadedAt` arrived. */
export const outdatedAfterLoad = (outdatedAt: number | undefined, loadedAt: number) => (outdatedAt !== undefined && loadedAt > outdatedAt ? undefined : outdatedAt);

/** Whether a retry also loads the claim again: someone came first and no claim was loaded since. */
export const retryReloadsClaim = (outdatedAt: number | undefined, loadedAt: number) => outdatedAt !== undefined && loadedAt <= outdatedAt;

/** The list with a condition the API gave back put in its place, or added at the end. */
export function withCondition(conditions: readonly Condition[], changed: Condition): Condition[] {
  return conditions.some((condition) => condition.id === changed.id) ? conditions.map((condition) => (condition.id === changed.id ? changed : condition)) : [...conditions, changed];
}

/** After these, the buttons stay away until the page is loaded anew. */
const ENDS = new Set<ConditionResult["kind"]>(["not-available", "signed-out"]);

/** The fields each form has, so an API error about one of them shows next to it. */
const FORM_FIELDS: Record<ConditionForm["kind"], readonly string[]> = {
  add: ["title", "reason", "blocking", "ownerId", "dueOn", "templateId"],
  change: ["ownerId", "dueOn"],
  waive: ["note"],
  link: ["documentId"],
};

/** The answers about the library entry of an add, said next to the add form with a way to send without it. */
const LIBRARY_ANSWERS = new Set<ConditionResult["kind"]>(["template-turned-off", "library-refused"]);

export type ConditionsAreaProps = {
  claim: Claim;
  list: ConditionList | "loading";
  today: string;
  allows: (permission: ConditionPermission) => boolean;
  form: ConditionForm | undefined;
  /** The open form closed because its condition changed while it was being edited. */
  stale: boolean;
  /** What is sending: "add", or the id of a condition. */
  sending: "add" | number | undefined;
  busy: boolean;
  reloading?: Reloading | undefined;
  result: ConditionResult | undefined;
  /** The entries of the organisation's library, loaded when the add form opened; empty when it has none or cannot load. */
  templates?: readonly ConditionTemplate[];
  /** The documents of the claim, loaded when a link form opened. */
  documents?: DocumentList | undefined;
  /** Someone came first, and the list shown is out of date until a fresh one arrives: nothing in it can be used. */
  outdated?: boolean;
  /** The last load of the list failed. */
  loadFailed?: boolean;
  /** A link or removal answered 404: the evidence's controls stay away until the list loaded again. */
  evidenceOff?: boolean;
  onRetry?: () => void;
  onForm: (form: ConditionForm | undefined) => void;
  onAdd: () => void;
  /** Sends the add form again without its library entry. */
  onAddWithout: () => void;
  onSave: (condition: Condition) => void;
  onMove: (condition: Condition, move: ConditionMove) => void;
  onWaive: (condition: Condition) => void;
  onLink: (condition: Condition) => void;
  onUnlink: (condition: Condition, linked: LinkedDocument) => void;
};

/** The owners to choose from, with the current owner kept as a choice when they are no longer in the list. */
function ownerChoices(owners: readonly ConditionOwner[], condition?: Condition): ConditionOwner[] {
  if (condition?.ownerId === null || condition?.ownerId === undefined || owners.some((owner) => owner.id === condition.ownerId)) return [...owners];
  return [...owners, { id: condition.ownerId, name: condition.owner ?? `Person ${condition.ownerId}`, role: "" }];
}

function OwnerSelect({ owners, value, invalid, onChange }: { owners: readonly ConditionOwner[]; value: number | null; invalid: boolean; onChange: (ownerId: number | null) => void }) {
  return (
    <Select name="ownerId" value={optionValue(value)} invalid={invalid} onChange={(event) => onChange(ownerFromOption(event.target.value))}>
      <option value="">Unassigned</option>
      {owners.map((owner) => (
        <option key={owner.id} value={String(owner.id)}>
          {ownerLabel(owner, owners)}
        </option>
      ))}
    </Select>
  );
}

/** The conditions of a claim: a summary, a table, the buttons the person may use, the forms and what came of a change. Without state. */
export function ConditionsArea({
  claim,
  list,
  today,
  allows,
  form,
  stale,
  sending,
  busy,
  reloading,
  result,
  templates = [],
  documents,
  outdated = false,
  loadFailed = false,
  evidenceOff = false,
  onRetry,
  onForm,
  onAdd,
  onAddWithout,
  onSave,
  onMove,
  onWaive,
  onLink,
  onUnlink,
}: ConditionsAreaProps) {
  // An older API counts no conditions, so nothing about them shows.
  if (claim.openBlockingConditions === undefined) return null;
  const undecided = isUndecided(claim);
  const writes = conditionWrites(claim, result) && !outdated;
  // That someone came first is said once the claim as it is now arrived, never next to the one that is out of date.
  const waiting = reloading !== undefined && (result?.kind === "condition-changed" || result?.kind === "claim-decided");
  const fieldError = result?.kind === "refused" && result.field !== undefined && form !== undefined && FORM_FIELDS[form.kind].includes(result.field) ? result : undefined;
  const errorOf = (field: string) => (fieldError?.field === field ? fieldError.message : undefined);
  const libraryAnswer = form?.kind === "add" && result !== undefined && LIBRARY_ANSWERS.has(result.kind) ? conditionMessage(result) : undefined;
  const message = waiting || fieldError !== undefined || libraryAnswer !== undefined ? undefined : conditionMessage(result);
  const loaded = list !== "loading" && list.kind === "loaded" ? list : undefined;
  const conditions = loaded?.conditions ?? [];
  const owners = loaded?.owners ?? [];
  const shownForm = loaded !== undefined && formAllowed(form, conditions, allows, writes) && !(evidenceOff && form?.kind === "link") ? form : undefined;
  const retry = onRetry !== undefined && (loadFailed || (list !== "loading" && list.kind === "failed"));

  return (
    <section className="mt-10">
      <Subheading>Conditions</Subheading>
      {list === "loading" && <Text className="mt-4">Loading…</Text>}
      {list !== "loading" && list.kind === "not-available" && <Text className="mt-4">{CONDITIONS_NOT_AVAILABLE_YET}</Text>}
      {list !== "loading" && list.kind === "failed" && <Text className="mt-4">{CONDITIONS_FAILED}</Text>}
      {list !== "loading" && list.kind === "signed-out" && <Text className="mt-4">{CONDITIONS_SIGNED_OUT}</Text>}
      {loaded && <Text className="mt-4">{conditionSummary(conditions, claim.openBlockingConditions)}</Text>}
      {loaded && !undecided && <Text className="mt-2">{CONDITIONS_READ_ONLY}</Text>}
      {loaded && conditions.length > 0 && (
        <Table className="mt-4">
          <TableHead>
            <TableRow>
              <TableHeader>Condition</TableHeader>
              <TableHeader>Kind</TableHeader>
              <TableHeader>Status</TableHeader>
              <TableHeader>Owner</TableHeader>
              <TableHeader>Due</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {conditions.map((condition) => {
              const moves = writes ? movesFor(condition, allows) : [];
              const changes = writes && allows("conditions.manage") && isConditionStatus(condition.status);
              const linking = writes && !evidenceOff && linksAllowed(condition, allows);
              const open = shownForm !== undefined && shownForm.kind !== "add" && shownForm.id === condition.id ? shownForm : undefined;
              const choices = open?.kind === "link" ? documentChoices(documents, claim.id, condition) : undefined;
              return (
                <TableRow key={condition.id}>
                  <TableCell className="whitespace-normal">
                    <span className="font-medium wrap-anywhere">{condition.title}</span>
                    <Text className="text-sm/5 whitespace-pre-wrap wrap-anywhere">{condition.reason}</Text>
                    {condition.statusNote !== null && <Text className="mt-1 text-sm/5 whitespace-pre-wrap wrap-anywhere">Note: {condition.statusNote}</Text>}
                    {condition.documents !== undefined && (
                      <div className="mt-2">
                        <Text className="text-sm/5 font-medium">Evidence:</Text>
                        {condition.documents.length === 0 && <Text className="text-sm/5">{NO_EVIDENCE}</Text>}
                        {condition.documents.length > 0 && (
                          <ul className="mt-1 space-y-1">
                            {condition.documents.map((linked) => (
                              <li key={linked.linkId} className="flex flex-wrap items-center gap-x-2">
                                <span className="text-sm/5 wrap-anywhere">{linked.fileName}</span>
                                <Text className="text-sm/5">
                                  {fileDetails(linked.uploadedAt, linked.sizeBytes)}. Linked by {linked.linkedBy ?? "Unknown"} on {linked.linkedOn}
                                </Text>
                                {linking && (
                                  <Button plain disabled={busy} onClick={() => onUnlink(condition, linked)}>
                                    Remove
                                  </Button>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                    {(moves.length > 0 || changes || linking) && open === undefined && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {moves.map((move) => (
                          <Button
                            key={move.to}
                            outline
                            disabled={busy}
                            onClick={() =>
                              move.needsNote ? onForm({ kind: "waive", id: condition.id, version: condition.version, status: condition.status, note: "" }) : onMove(condition, move)
                            }
                          >
                            {sending === condition.id && !move.needsNote ? "Saving…" : moveWords(move)}
                          </Button>
                        ))}
                        {changes && (
                          <Button
                            plain
                            disabled={busy}
                            onClick={() => onForm({ kind: "change", id: condition.id, version: condition.version, status: condition.status, ownerId: condition.ownerId, dueOn: condition.dueOn ?? "" })}
                          >
                            Change owner or due date
                          </Button>
                        )}
                        {linking && (
                          <Button plain disabled={busy} onClick={() => onForm({ kind: "link", id: condition.id, version: condition.version, status: condition.status, documentId: "" })}>
                            Link a document
                          </Button>
                        )}
                      </div>
                    )}
                    {open?.kind === "link" && (
                      <div className="mt-4 max-w-md">
                        {choices === "loading" && <Text>Loading…</Text>}
                        {choices === "failed" && <Text role="alert">{DOCUMENTS_FAILED}</Text>}
                        {Array.isArray(choices) && choices.length === 0 && <Text>{(condition.documents ?? []).length === 0 ? UPLOAD_FIRST : ALL_LINKED}</Text>}
                        {Array.isArray(choices) && choices.length > 0 && (
                          <Field disabled={busy}>
                            <Label>Document</Label>
                            <FieldHint>{LINK_HINT}</FieldHint>
                            <Select name="documentId" value={open.documentId} invalid={errorOf("documentId") !== undefined} onChange={(event) => onForm({ ...open, documentId: event.target.value })}>
                              <option value="">Choose a document</option>
                              {choices.map((document) => (
                                <option key={document.id} value={document.id}>
                                  {`${document.fileName} (${fileDetails(document.createdAt, document.sizeBytes)})`}
                                </option>
                              ))}
                            </Select>
                            {errorOf("documentId") && <ErrorMessage>{errorOf("documentId")}</ErrorMessage>}
                          </Field>
                        )}
                        <div className="mt-4 flex gap-2">
                          {Array.isArray(choices) && choices.length > 0 && (
                            <Button disabled={busy || open.documentId === ""} onClick={() => onLink(condition)}>
                              {sending === condition.id ? "Linking…" : "Link"}
                            </Button>
                          )}
                          <Button plain disabled={busy} onClick={() => onForm(undefined)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}
                    {open?.kind === "waive" && (
                      <div className="mt-4 max-w-md">
                        <Field disabled={busy}>
                          <Label>Why is it waived?</Label>
                          <Textarea name="note" rows={2} value={open.note} invalid={(open.error ?? errorOf("note")) !== undefined} onChange={(event) => onForm({ ...open, note: event.target.value, error: undefined })} />
                          {(open.error ?? errorOf("note")) && <ErrorMessage>{open.error ?? errorOf("note")}</ErrorMessage>}
                        </Field>
                        <div className="mt-4 flex gap-2">
                          <Button disabled={busy} onClick={() => onWaive(condition)}>
                            {sending === condition.id ? "Waiving…" : "Waive"}
                          </Button>
                          <Button plain disabled={busy} onClick={() => onForm(undefined)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}
                    {open?.kind === "change" && (
                      <div className="mt-4 max-w-md">
                        <FieldGroup>
                          <Field disabled={busy}>
                            <Label>Owner</Label>
                            <OwnerSelect owners={ownerChoices(owners, condition)} value={open.ownerId} invalid={errorOf("ownerId") !== undefined} onChange={(ownerId) => onForm({ ...open, ownerId, error: undefined })} />
                            {errorOf("ownerId") && <ErrorMessage>{errorOf("ownerId")}</ErrorMessage>}
                          </Field>
                          <Field disabled={busy}>
                            <Label>Due date</Label>
                            <FieldHint>Optional.</FieldHint>
                            <Input type="date" name="dueOn" min={today} value={open.dueOn} invalid={(open.error ?? errorOf("dueOn")) !== undefined} onChange={(event) => onForm({ ...open, dueOn: event.target.value, error: undefined })} />
                            {(open.error ?? errorOf("dueOn")) && <ErrorMessage>{open.error ?? errorOf("dueOn")}</ErrorMessage>}
                          </Field>
                        </FieldGroup>
                        <div className="mt-4 flex gap-2">
                          <Button disabled={busy || Object.keys(changeOf(condition, open.ownerId, open.dueOn)).length === 0} onClick={() => onSave(condition)}>
                            {sending === condition.id ? "Saving…" : "Save"}
                          </Button>
                          <Button plain disabled={busy} onClick={() => onForm(undefined)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{condition.blocking ? <Badge color="red">Blocking</Badge> : <Badge color="zinc">Not blocking</Badge>}</TableCell>
                  <TableCell>
                    <Badge color={conditionStatusColor(condition.status)}>{conditionStatusLabel(condition.status)}</Badge>
                  </TableCell>
                  <TableCell>{condition.owner ?? "Unassigned"}</TableCell>
                  <TableCell>
                    {condition.dueOn ?? "No due date"}
                    {isOverdue(condition, today) && (
                      <Badge color="red" className="ml-2">
                        Overdue
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {loaded && writes && allows("conditions.manage") && shownForm?.kind !== "add" && (
        <div className="mt-6">
          <Button outline disabled={busy} onClick={() => onForm(NEW_ADD_FORM)}>
            Add a condition
          </Button>
        </div>
      )}
      {shownForm?.kind === "add" && (
        <AddConditionForm
          form={shownForm}
          owners={owners}
          templates={templates}
          today={today}
          busy={busy}
          sending={sending === "add"}
          errorOf={errorOf}
          libraryAnswer={libraryAnswer}
          onForm={onForm}
          onAdd={onAdd}
          onAddWithout={onAddWithout}
        />
      )}
      {loaded && outdated && !loadFailed && reloading === undefined && <Text className="mt-4">{CONDITIONS_OUTDATED}</Text>}
      {loaded && loadFailed && (
        <Text role="alert" className="mt-4">
          {CONDITIONS_NOT_RELOADED}
        </Text>
      )}
      {retry && (
        <div className="mt-4">
          <Button outline disabled={busy} onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
      {stale && (
        <Text role="alert" className="mt-4">
          {CONDITION_CHANGED_WHILE_EDITING}
        </Text>
      )}
      {message && (
        <Text role="alert" className="mt-4">
          {message}
        </Text>
      )}
      {reloading && <Text className="mt-4">{reloadingMessage(reloading)}</Text>}
    </section>
  );
}

type AddConditionFormProps = {
  form: AddForm;
  owners: readonly ConditionOwner[];
  templates: readonly ConditionTemplate[];
  today: string;
  busy: boolean;
  sending: boolean;
  errorOf: (field: string) => string | undefined;
  /** What the API said about the library entry, with a way to send without it. */
  libraryAnswer: string | undefined;
  onForm: (form: AddForm | undefined) => void;
  onAdd: () => void;
  onAddWithout: () => void;
};

/** The add form, as typed, with the library's choice first while the library has an active entry. */
function AddConditionForm({ form, owners, templates, today, busy, sending, errorOf, libraryAnswer, onForm, onAdd, onAddWithout }: AddConditionFormProps) {
  const active = templates.filter((template) => template.active);
  const picked = active.some((template) => template.id === form.templateId) ? String(form.templateId) : "";
  const set = (draft: Partial<ConditionInput>) => onForm({ ...form, draft: { ...form.draft, ...draft } });
  const errorFor = (field: keyof ConditionErrors) => form.errors[field] ?? errorOf(field);
  return (
    <form
      className="mt-6 max-w-xl"
      noValidate
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        onAdd();
      }}
    >
      <FieldGroup>
        {form.libraryOff !== true && active.length > 0 && (
          <Field disabled={busy}>
            <Label>Start from the library</Label>
            <FieldHint>An entry fills in the fields below, which you can still change.</FieldHint>
            <Select
              name="templateId"
              value={picked}
              invalid={errorOf("templateId") !== undefined}
              onChange={(event) => onForm(pickTemplate(form, active.find((template) => String(template.id) === event.target.value), today))}
            >
              <option value="">Write my own</option>
              {active.map((template) => (
                <option key={template.id} value={String(template.id)}>
                  {template.title}
                </option>
              ))}
            </Select>
            {errorOf("templateId") && <ErrorMessage>{errorOf("templateId")}</ErrorMessage>}
          </Field>
        )}
        <Field disabled={busy}>
          <Label>Title</Label>
          <FieldHint>Up to {TITLE_LIMIT} characters.</FieldHint>
          <Input name="title" value={form.draft.title} invalid={errorFor("title") !== undefined} onChange={(event) => set({ title: event.target.value })} />
          {errorFor("title") && <ErrorMessage>{errorFor("title")}</ErrorMessage>}
        </Field>
        <Field disabled={busy}>
          <Label>Reason</Label>
          <FieldHint>Why it is needed. Up to {REASON_LIMIT.toLocaleString("en-US")} characters.</FieldHint>
          <Textarea name="reason" rows={3} value={form.draft.reason} invalid={errorFor("reason") !== undefined} onChange={(event) => set({ reason: event.target.value })} />
          {errorFor("reason") && <ErrorMessage>{errorFor("reason")}</ErrorMessage>}
        </Field>
        <CheckboxField disabled={busy}>
          <Checkbox name="blocking" checked={form.draft.blocking} onChange={(blocking) => set({ blocking })} />
          <Label>Blocking</Label>
          <FieldHint>The claim cannot be approved until it is cleared or waived.</FieldHint>
        </CheckboxField>
        {errorOf("blocking") && <ErrorMessage>{errorOf("blocking")}</ErrorMessage>}
        <Field disabled={busy}>
          <Label>Owner</Label>
          <OwnerSelect owners={owners} value={form.draft.ownerId} invalid={errorOf("ownerId") !== undefined} onChange={(ownerId) => set({ ownerId })} />
          {errorOf("ownerId") && <ErrorMessage>{errorOf("ownerId")}</ErrorMessage>}
        </Field>
        <Field disabled={busy}>
          <Label>Due date</Label>
          <FieldHint>Optional.</FieldHint>
          <Input type="date" name="dueOn" min={today} value={form.draft.dueOn} invalid={errorFor("dueOn") !== undefined} onChange={(event) => set({ dueOn: event.target.value })} />
          {errorFor("dueOn") && <ErrorMessage>{errorFor("dueOn")}</ErrorMessage>}
        </Field>
      </FieldGroup>
      {libraryAnswer && (
        <div className="mt-6">
          <Text role="alert">{libraryAnswer}</Text>
          <Button outline className="mt-2" disabled={busy} onClick={onAddWithout}>
            Add without the library link
          </Button>
        </div>
      )}
      <div className="mt-6 flex gap-2">
        <Button type="submit" disabled={busy}>
          {sending ? "Adding…" : "Add condition"}
        </Button>
        <Button plain disabled={busy} onClick={() => onForm(undefined)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export type ConditionsSectionProps = {
  organisationId: number;
  claim: Claim;
  /** The load generation at which the claim shown started loading. The list loads again whenever it moves. */
  loadedAt: number;
  canManage: boolean;
  canClear: boolean;
  canWaive: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  /** An attempt starts: every load on its way is stale. Gives the attempt's generation. */
  onAttempt: () => number;
  /** Its answer came, whatever it is. */
  onAnswered: (attemptAt: number) => Answered;
  /** The API confirmed a change of a condition: the claim loads again, and every change waits for it. */
  onConditionChanged: (answered: Answered) => void;
  /** Someone changed the condition or decided the claim first: load the claim again. */
  onReload: () => void;
  reloading?: Reloading | undefined;
  onConflict?: ((answeredAt: number) => void) | undefined;
  /** The uploads confirmed on the page: each one loads the documents to link again while a link form is open. */
  uploads?: number;
  today?: string;
};

/** Lists, adds, changes and moves the conditions of a claim, one change at a time with the other sections. */
export function ConditionsSection({
  organisationId,
  claim,
  loadedAt,
  canManage,
  canClear,
  canWaive,
  busy,
  onBusy,
  onAttempt,
  onAnswered,
  onConditionChanged,
  onReload,
  reloading,
  onConflict,
  uploads = 0,
  today = todayInUtc(new Date()),
}: ConditionsSectionProps) {
  const [list, setList] = useState<ConditionList | "loading">("loading");
  const [form, setForm] = useState<ConditionForm>();
  const [stale, setStale] = useState(false);
  const [sending, setSending] = useState<"add" | number>();
  const [result, setResult] = useState<ConditionResult>();
  const [attemptAt, setAttemptAt] = useState(0);
  const [loaded, setLoaded] = useState(claim);
  const [seenList, setSeenList] = useState(list);
  // The generation of the answer that said someone came first: the list stays out of date until one loaded after it.
  const [outdatedAt, setOutdatedAt] = useState<number>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [retries, setRetries] = useState(0);
  // The library loads each time the add form opens, and again when an entry turned out to be turned off.
  const [library, setLibrary] = useState<TemplateList>();
  const [libraryAsks, setLibraryAsks] = useState(0);
  // The claim's documents load each time a link form opens, so the choice holds what was uploaded since.
  const [documents, setDocuments] = useState<DocumentList>();
  const [documentAsks, setDocumentAsks] = useState(0);
  const [seenUploads, setSeenUploads] = useState(uploads);
  // A link or removal answered 404: the evidence's controls go, and the list loads again, which decides on them anew.
  const [evidenceOff, setEvidenceOff] = useState(false);
  const [evidenceAsks, setEvidenceAsks] = useState(0);
  // Followed during the render, as the other sections follow a fresh claim.
  if (loaded !== claim) {
    setLoaded(claim);
    setResult(conditionResultAfterLoad(result, loadedAt, attemptAt));
  }
  // A document uploaded on the page shows in an open link form's choice.
  if (seenUploads !== uploads) {
    setSeenUploads(uploads);
    if (asksDocumentsAgain(form, seenUploads, uploads)) setDocumentAsks((count) => count + 1);
  }
  // A list loaded again closes a change or waiver of a condition that changed meanwhile, so an old draft never goes out.
  if (seenList !== list) {
    setSeenList(list);
    const after = list !== "loading" && list.kind === "loaded" ? formAfterList(form, list.conditions) : undefined;
    if (after?.stale === true) {
      setForm(undefined);
      setStale(true);
    }
  }

  const available = claim.openBlockingConditions !== undefined;
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    void loadConditions(organisationId, claim.id, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      setLoadFailed(outcome.kind === "failed");
      if (outcome.kind === "loaded") {
        setOutdatedAt((at) => outdatedAfterLoad(at, loadedAt));
        setEvidenceOff(false);
      }
      // A failed load again keeps the list shown, which the claim loaded again still holds.
      setList((current) => (outcome.kind === "failed" && current !== "loading" && current.kind === "loaded" ? current : outcome));
    });
    return () => controller.abort();
  }, [organisationId, claim.id, loadedAt, available, retries, evidenceAsks]);

  useEffect(() => {
    if (libraryAsks === 0) return;
    const controller = new AbortController();
    void loadTemplates(organisationId, controller.signal).then((outcome) => {
      if (!controller.signal.aborted) setLibrary(outcome);
    });
    return () => controller.abort();
  }, [organisationId, libraryAsks]);

  useEffect(() => {
    if (documentAsks === 0) return;
    const controller = new AbortController();
    void loadDocuments(organisationId, claim.id, controller.signal).then((outcome) => {
      if (!controller.signal.aborted) setDocuments(outcome);
    });
    return () => controller.abort();
  }, [organisationId, claim.id, documentAsks]);

  const allows = (permission: ConditionPermission) => (permission === "conditions.waive" ? canWaive : permission === "conditions.clear" ? canClear : canManage);

  // A draft the person may no longer send, as the claim was decided, the condition went or moved out of reach, or the
  // role changed, is dropped.
  if (list !== "loading" && list.kind === "loaded" && !formAllowed(form, list.conditions, allows, conditionWrites(claim, result))) setForm(undefined);

  const onRetry = () => {
    if (busy) return;
    setRetries((count) => count + 1);
    // Once someone came first, the claim loads again too, unless it already did since.
    if (retryReloadsClaim(outdatedAt, loadedAt)) onReload();
  };

  const send = (what: "add" | number, change: () => Promise<ConditionResult>, after?: (answer: ConditionResult) => void) => {
    if (busy) return;
    const at = onAttempt();
    setAttemptAt(at);
    setSending(what);
    setStale(false);
    setResult(undefined);
    onBusy(true);
    void change().then((answer) => {
      const answered = onAnswered(at);
      setAttemptAt(answered.at);
      setSending(undefined);
      setResult(answer);
      if (answer.kind === "condition-changed" || answer.kind === "claim-decided") setOutdatedAt(answered.at);
      if (answer.kind === "evidence-not-available") {
        setForm((current) => (current?.kind === "link" ? undefined : current));
        setEvidenceOff(true);
        setEvidenceAsks((count) => count + 1);
      }
      after?.(answer);
      settleAnswer(answer.kind === "condition-changed" || answer.kind === "claim-decided", answered, { onBusy, onConflict, onReload });
      if (answer.kind !== "changed") return;
      setForm(undefined);
      setList((current) => (current !== "loading" && current.kind === "loaded" ? { ...current, conditions: withCondition(current.conditions, answer.condition) } : current));
      onConditionChanged(answered);
    });
  };

  const sendAdd = (add: AddForm) => {
    const checked = checkCondition(add.draft, today);
    if (!checked.ok) return setForm({ ...add, errors: checked.errors });
    setForm({ ...add, errors: {} });
    send("add", () => addCondition(organisationId, claim.id, withTemplate(checked.condition, add.templateId)), (answer) => {
      // The entry was turned off meanwhile: the list shows what is left to pick. Everything typed stays, without the entry.
      if (answer.kind === "template-turned-off") setLibraryAsks((count) => count + 1);
      // An API without the library: its choice hides. Only the person sends again, and never with the entry.
      setForm((current) => (current?.kind === "add" ? addFormAfterAnswer(current, answer) : current));
    });
  };

  const onAdd = () => {
    if (form?.kind === "add") sendAdd(form);
  };

  const onAddWithout = () => {
    if (form?.kind === "add") sendAdd({ ...form, templateId: null });
  };

  const onSave = (condition: Condition) => {
    if (form?.kind !== "change" || form.id !== condition.id) return;
    const change = changeOf(condition, form.ownerId, form.dueOn);
    const due = change.dueOn === undefined || change.dueOn === null ? undefined : dueError(change.dueOn, today);
    if (due !== undefined) return setForm({ ...form, error: due });
    if (Object.keys(change).length === 0) return;
    send(condition.id, () => changeCondition(organisationId, condition, change));
  };

  const onWaive = (condition: Condition) => {
    if (form?.kind !== "waive" || form.id !== condition.id || !isConditionStatus(condition.status)) return;
    const error = waiveNoteError(form.note);
    if (error !== undefined) return setForm({ ...form, error });
    send(condition.id, () => moveCondition(organisationId, condition, "waived", form.note.trim()));
  };

  const onMove = (condition: Condition, move: ConditionMove) => {
    setForm(undefined);
    send(condition.id, () => moveCondition(organisationId, condition, move.to));
  };

  const onLink = (condition: Condition) => {
    if (form?.kind !== "link" || form.id !== condition.id || form.documentId === "") return;
    send(condition.id, () => linkDocument(organisationId, claim.id, condition.id, form.documentId));
  };

  const onUnlink = (condition: Condition, linked: LinkedDocument) => {
    setForm(undefined);
    send(condition.id, () => unlinkDocument(organisationId, claim.id, condition.id, linked.linkId));
  };

  return (
    <ConditionsArea
      claim={claim}
      list={list}
      today={today}
      allows={allows}
      form={form}
      stale={stale}
      sending={sending}
      busy={busy}
      reloading={reloading}
      result={result}
      templates={library?.kind === "loaded" ? library.templates : []}
      documents={documents}
      outdated={outdatedAt !== undefined}
      loadFailed={loadFailed}
      evidenceOff={evidenceOff}
      onRetry={onRetry}
      onForm={(next) => {
        setStale(false);
        // A refusal says nothing more once its input is edited, and no message outlives the form it was about.
        // A pick of another entry, or of none, leaves what was said about the last one behind.
        const repicked = next?.kind === "add" && form?.kind === "add" && next.templateId !== form.templateId;
        if (result?.kind === "refused" || next?.kind !== form?.kind || repicked) setResult(undefined);
        if (next?.kind === "add" && form?.kind !== "add") setLibraryAsks((count) => count + 1);
        if (next?.kind === "link" && (form?.kind !== "link" || form.id !== next.id)) {
          setDocuments(undefined);
          setDocumentAsks((count) => count + 1);
        }
        setForm(next);
      }}
      onAdd={onAdd}
      onAddWithout={onAddWithout}
      onSave={onSave}
      onMove={onMove}
      onWaive={onWaive}
      onLink={onLink}
      onUnlink={onUnlink}
    />
  );
}
