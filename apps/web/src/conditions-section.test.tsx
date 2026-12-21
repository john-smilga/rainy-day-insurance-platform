import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Claim } from "./claims";
import type { ConditionTemplate } from "./condition-library";
import { type Condition, CONDITION_CHANGED, EVIDENCE_NOT_AVAILABLE, CONDITIONS_NOT_AVAILABLE, type ConditionPermission, LIBRARY_REFUSED, TEMPLATE_TURNED_OFF } from "./conditions";
import type { ClaimDocument, DocumentList } from "./documents";
import {
  addFormAfterAnswer,
  ALL_CLEARED,
  ALL_LINKED,
  asksDocumentsAgain,
  CONDITION_CHANGED_WHILE_EDITING,
  CONDITIONS_FAILED,
  CONDITIONS_NOT_AVAILABLE_YET,
  CONDITIONS_NOT_RELOADED,
  CONDITIONS_OUTDATED,
  CONDITIONS_READ_ONLY,
  ConditionsArea,
  DOCUMENTS_FAILED,
  documentChoices,
  fileDetails,
  LINK_HINT,
  linksAllowed,
  NO_EVIDENCE,
  UPLOAD_FIRST,
  type ConditionsAreaProps,
  conditionSummary,
  conditionWrites,
  formAfterList,
  formAllowed,
  outdatedAfterLoad,
  retryReloadsClaim,
  NEW_ADD_FORM,
  NO_CONDITIONS,
  pickTemplate,
  withCondition,
  withTemplate,
} from "./conditions-section";
import { LOADING_CLAIM, RELOADING_CLAIM } from "./owner-section";

const claimOf = (fields: Partial<Claim> = {}): Claim => ({
  id: 7,
  policyNumber: "RD-00000007",
  product: "home",
  holderName: "Ada Rainwater",
  description: "Someone took the bicycle",
  status: "open",
  amountCents: 125_050,
  reportedOn: "2026-07-01",
  channel: "web",
  decidedOn: null,
  openBlockingConditions: 1,
  ...fields,
});

const CONDITION: Condition = {
  id: 9,
  claimId: 7,
  title: "Police report",
  reason: "A theft is paid only with the report of the police.",
  blocking: true,
  status: "open",
  statusNote: null,
  ownerId: 4,
  owner: "Morgan Made-up",
  dueOn: "2026-12-28",
  createdBy: "Avery Made-up",
  createdOn: "2026-12-20",
  version: 1,
};
const BANK: Condition = { ...CONDITION, id: 10, title: "Bank details for the payment", blocking: false, ownerId: null, owner: null, dueOn: null };

const OWNERS = [
  { id: 3, name: "Avery Made-up", role: "handler" },
  { id: 4, name: "Morgan Made-up", role: "adjuster" },
];

const handler = (permission: ConditionPermission) => permission === "conditions.manage";
const manager = () => true;
const admin = () => false;

const loaded = (conditions: Condition[]) => ({ kind: "loaded" as const, conditions, owners: OWNERS });

const draw = (props: Partial<ConditionsAreaProps> = {}) =>
  renderToStaticMarkup(
    <ConditionsArea
      claim={claimOf()}
      list={loaded([CONDITION, BANK])}
      today="2026-12-21"
      allows={handler}
      form={undefined}
      stale={false}
      sending={undefined}
      busy={false}
      result={undefined}
      onForm={() => undefined}
      onAdd={() => undefined}
      onAddWithout={() => undefined}
      onSave={() => undefined}
      onMove={() => undefined}
      onWaive={() => undefined}
      onLink={() => undefined}
      onUnlink={() => undefined}
      {...props}
    />,
  );

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => match[1]?.replace(/<[^>]*>/g, ""));
const disabledButtons = (html: string) => [...html.matchAll(/<button([^>]*)>/g)].filter((match) => / disabled=""/.test(match[1] ?? "")).length;

describe("the conditions section", () => {
  it("draws nothing for a claim of an older API without the count", () => {
    const { openBlockingConditions: _count, ...older } = claimOf();
    expect(draw({ claim: older })).toBe("");
  });

  it("says how many blocking conditions are open, none yet, or that every one is done", () => {
    expect(conditionSummary([], 0)).toBe(NO_CONDITIONS);
    expect(conditionSummary([CONDITION], 1)).toBe("1 blocking condition open.");
    expect(conditionSummary([CONDITION, BANK], 2)).toBe("2 blocking conditions open.");
    expect(conditionSummary([BANK], 0)).toBe(ALL_CLEARED);
    expect(draw({ list: loaded([]), claim: claimOf({ openBlockingConditions: 0 }) })).toContain(NO_CONDITIONS);
  });

  it("shows each condition with its reason, its kind and status as badges, its owner and its due day", () => {
    const html = draw();
    for (const text of ["Police report", "A theft is paid only with the report of the police.", ">Blocking<", ">Not blocking<", ">Open<", "Morgan Made-up", "2026-12-28", "Unassigned", "No due date"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Overdue");
  });

  it("marks one open or received after its due day as overdue, never a cleared one, and shows a note", () => {
    expect(draw({ today: "2026-12-29" })).toContain(">Overdue<");
    expect(draw({ today: "2026-12-29", list: loaded([{ ...CONDITION, status: "cleared" }]) })).not.toContain("Overdue");
    const html = draw({ list: loaded([{ ...CONDITION, status: "waived", statusNote: "Made-up photos are enough." }]) });
    expect(html).toContain("Note: Made-up photos are enough.");
    expect(html).toContain(">Waived<");
  });

  it("gives a handler Mark received and the change, never Clear or Waive", () => {
    expect(buttons(draw())).toEqual(["Mark received", "Change owner or due date", "Mark received", "Change owner or due date", "Add a condition"]);
    expect(buttons(draw({ list: loaded([{ ...CONDITION, status: "received" }]) }))).toEqual(["Back to open", "Change owner or due date", "Add a condition"]);
  });

  it("gives a manager every move, and Reopen on a waived one", () => {
    expect(buttons(draw({ allows: manager, list: loaded([CONDITION]) }))).toEqual(["Mark received", "Clear", "Waive…", "Change owner or due date", "Add a condition"]);
    expect(buttons(draw({ allows: manager, list: loaded([{ ...CONDITION, status: "waived", statusNote: "Made up" }]) }))).toEqual(["Reopen", "Change owner or due date", "Add a condition"]);
  });

  it("gives an admin the list without a button", () => {
    const html = draw({ allows: admin });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain("Police report");
  });

  it("is read only on a decided claim, with its words", () => {
    const html = draw({ allows: manager, claim: claimOf({ status: "approved", openBlockingConditions: 0 }), list: loaded([{ ...CONDITION, status: "cleared" }]) });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain(CONDITIONS_READ_ONLY);
  });

  it("turns every button off while anything on the page is busy", () => {
    expect(disabledButtons(draw())).toBe(0);
    const html = draw({ busy: true });
    expect(disabledButtons(html)).toBe(buttons(html).length);
  });

  it("draws the add form with the Blocking box ticked, and the errors next to their inputs", () => {
    const html = draw({ form: { ...NEW_ADD_FORM, errors: { title: "Enter a title." } }, result: { kind: "refused", message: "Choose a later day.", field: "dueOn" } });
    expect(html).toContain('name="title"');
    expect(html).toContain('name="reason"');
    expect(html).toMatch(/aria-checked="true"[^>]*>|data-checked/);
    expect(html).toContain("Enter a title.");
    expect(html).toContain("Choose a later day.");
    expect(html).not.toContain('role="alert"');
    expect(buttons(html)).toContain("Add condition");
  });

  it("draws the waiver's note with Waive and Cancel, and its error", () => {
    const html = draw({ allows: manager, form: { kind: "waive", id: 9, version: 1, status: "open", note: "", error: "Say why the condition is waived." } });
    expect(html).toContain("Why is it waived?");
    expect(html).toContain("Say why the condition is waived.");
    expect(buttons(html).slice(0, 2)).toEqual(["Waive", "Cancel"]);
  });

  it("turns Save off while nothing in the change differs from the condition", () => {
    const same = draw({ form: { kind: "change", id: 9, version: 1, status: "open", ownerId: 4, dueOn: "2026-12-28" } });
    const saveOf = (html: string) => html.match(/<button([^>]*)>(?:(?!<\/button>).)*Save</)?.[1] ?? "";
    expect(saveOf(same)).toMatch(/ disabled=""/);
    const other = draw({ form: { kind: "change", id: 9, version: 1, status: "open", ownerId: 3, dueOn: "2026-12-28" } });
    expect(saveOf(other)).not.toMatch(/ disabled=""/);
  });

  it("says a form closed because its condition changed meanwhile", () => {
    expect(draw({ stale: true })).toContain(CONDITION_CHANGED_WHILE_EDITING);
  });

  it("says Loading while the claim loads again, then that someone came first once it arrived", () => {
    const waiting = draw({ result: { kind: "condition-changed" }, reloading: "after-conflict" });
    expect(waiting).toContain(RELOADING_CLAIM);
    expect(waiting).not.toContain(CONDITION_CHANGED);
    expect(draw({ result: { kind: "condition-changed" } })).toContain(CONDITION_CHANGED);
    expect(draw({ reloading: "after-change" })).toContain(LOADING_CLAIM);
  });

  it("takes the buttons away after a write answered 404, until the page loads anew", () => {
    const html = draw({ result: { kind: "not-available" } });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain(CONDITIONS_NOT_AVAILABLE);
  });

  it("keeps an out-of-date list without a button or a form until a fresh one arrives", () => {
    const html = draw({ allows: manager, outdated: true, form: { kind: "change", id: 9, version: 1, status: "open", ownerId: 4, dueOn: "" } });
    expect(html).toContain("Police report");
    expect(buttons(html)).toEqual([]);
    expect(html).not.toContain('name="dueOn"');
    expect(html).toContain(CONDITIONS_OUTDATED);
    expect(draw({ outdated: true, reloading: "after-conflict" })).not.toContain(CONDITIONS_OUTDATED);
    expect(draw({ outdated: true, form: NEW_ADD_FORM })).not.toContain('name="title"');
  });

  it("offers Try again when a load failed, with the list kept but out of date, or with none", () => {
    const kept = draw({ outdated: true, loadFailed: true, onRetry: () => undefined });
    expect(kept).toContain(CONDITIONS_NOT_RELOADED);
    expect(kept).not.toContain(CONDITIONS_OUTDATED);
    expect(buttons(kept)).toEqual(["Try again"]);
    const none = draw({ list: { kind: "failed" }, onRetry: () => undefined });
    expect(buttons(none)).toEqual(["Try again"]);
    expect(disabledButtons(draw({ list: { kind: "failed" }, onRetry: () => undefined, busy: true }))).toBe(1);
    expect(buttons(draw())).not.toContain("Try again");
  });

  it("draws a form only while the person may still send it", () => {
    expect(draw({ allows: admin, form: NEW_ADD_FORM })).not.toContain('name="title"');
    expect(draw({ allows: admin, form: { kind: "change", id: 9, version: 1, status: "open", ownerId: 4, dueOn: "" } })).not.toContain('name="dueOn"');
    expect(draw({ allows: handler, form: { kind: "waive", id: 9, version: 1, status: "open", note: "" } })).not.toContain("Why is it waived?");
    expect(draw({ claim: claimOf({ status: "approved", decidedOn: "2026-12-20" }), allows: manager, form: NEW_ADD_FORM })).not.toContain('name="title"');
    expect(draw({ result: { kind: "not-available" }, form: NEW_ADD_FORM })).not.toContain('name="title"');
  });

  it("tells apart two possible owners of the same name by their role and id", () => {
    const twins = [
      { id: 3, name: "Sam Made-up", role: "handler" },
      { id: 5, name: "Sam Made-up", role: "adjuster" },
      { id: 4, name: "Morgan Made-up", role: "adjuster" },
    ];
    const html = draw({ list: { kind: "loaded", conditions: [CONDITION], owners: twins }, form: NEW_ADD_FORM });
    expect(html).toContain("Sam Made-up (handler, #3)");
    expect(html).toContain("Sam Made-up (adjuster, #5)");
    expect(html).toContain(">Morgan Made-up</option>");
  });

  it("says when the list is not there, or failed to load", () => {
    expect(draw({ list: { kind: "not-available" } })).toContain(CONDITIONS_NOT_AVAILABLE_YET);
    expect(draw({ list: { kind: "failed" } })).toContain(CONDITIONS_FAILED);
    expect(draw({ list: "loading" })).toContain("Loading…");
  });
});

describe("the forms and the list", () => {
  it("close a change or waiver whose condition changed version or status, or went, and keep the add form", () => {
    const change = { kind: "change" as const, id: 9, version: 1, status: "open", ownerId: 4, dueOn: "" };
    expect(formAfterList(change, [CONDITION])).toEqual({ form: change, stale: false });
    expect(formAfterList(change, [{ ...CONDITION, version: 2 }])).toEqual({ form: undefined, stale: true });
    expect(formAfterList({ kind: "waive", id: 9, version: 1, status: "open", note: "x" }, [{ ...CONDITION, status: "received" }])).toEqual({ form: undefined, stale: true });
    expect(formAfterList(change, [])).toEqual({ form: undefined, stale: true });
    expect(formAfterList(NEW_ADD_FORM, [])).toEqual({ form: NEW_ADD_FORM, stale: false });
  });

  it("allow a form only with the right permission, a claim that may change and, for a change or waiver, its condition", () => {
    const add = NEW_ADD_FORM;
    const change = { kind: "change" as const, id: 9, version: 1, status: "open", ownerId: 4, dueOn: "" };
    const waive = { kind: "waive" as const, id: 9, version: 1, status: "open", note: "x" };
    expect(formAllowed(undefined, [], admin, false)).toBe(true);
    expect(formAllowed(add, [], handler, true)).toBe(true);
    expect(formAllowed(add, [], admin, true)).toBe(false);
    expect(formAllowed(add, [], manager, false)).toBe(false);
    expect(formAllowed(change, [CONDITION], handler, true)).toBe(true);
    expect(formAllowed(change, [], handler, true)).toBe(false);
    expect(formAllowed(change, [{ ...CONDITION, status: "on_hold" }], handler, true)).toBe(false);
    expect(formAllowed(waive, [CONDITION], manager, true)).toBe(true);
    expect(formAllowed(waive, [CONDITION], handler, true)).toBe(false);
    expect(formAllowed(waive, [{ ...CONDITION, status: "cleared" }], manager, true)).toBe(false);
  });

  it("keep the list out of date until one loaded with a claim after the conflict, and reload the claim on a retry until then", () => {
    expect(outdatedAfterLoad(undefined, 3)).toBeUndefined();
    expect(outdatedAfterLoad(5, 5)).toBe(5);
    expect(outdatedAfterLoad(5, 4)).toBe(5);
    expect(outdatedAfterLoad(5, 6)).toBeUndefined();
    expect(retryReloadsClaim(5, 5)).toBe(true);
    expect(retryReloadsClaim(5, 6)).toBe(false);
    expect(retryReloadsClaim(undefined, 1)).toBe(false);
  });

  it("let conditions change only on an undecided claim, and never after the API said they are gone", () => {
    expect(conditionWrites(claimOf(), undefined)).toBe(true);
    expect(conditionWrites(claimOf({ status: "rejected", decidedOn: "2026-12-20" }), undefined)).toBe(false);
    expect(conditionWrites(claimOf(), { kind: "signed-out" })).toBe(false);
    expect(conditionWrites(claimOf(), { kind: "condition-changed" })).toBe(true);
  });

  it("put a condition the API gave back in its place, or at the end", () => {
    const moved = { ...CONDITION, status: "received", version: 2 };
    expect(withCondition([CONDITION, BANK], moved)).toEqual([moved, BANK]);
    expect(withCondition([CONDITION], BANK)).toEqual([CONDITION, BANK]);
  });
});

const ENTRY: ConditionTemplate = { id: 3, title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: false, dueInDays: 14, active: true, version: 1 };
const OFF: ConditionTemplate = { ...ENTRY, id: 4, title: "Proof of ownership", active: false };

describe("the library in the add form", () => {
  const options = (html: string) => [...(/<select[^>]*name="templateId"[^>]*>(.*?)<\/select>/.exec(html)?.[1] ?? "").matchAll(/<option[^>]*>(.*?)<\/option>/g)].map((match) => match[1]);

  it("offers Write my own and the active entries only, and only once the library loaded with one", () => {
    expect(options(draw({ form: NEW_ADD_FORM, templates: [ENTRY, OFF] }))).toEqual(["Write my own", "Made-up survey report"]);
    expect(draw({ form: NEW_ADD_FORM, templates: [ENTRY] })).toContain("Start from the library");
    expect(draw({ form: NEW_ADD_FORM, templates: [OFF] })).not.toContain("Start from the library");
    expect(draw({ form: NEW_ADD_FORM, templates: [] })).not.toContain("Start from the library");
    expect(draw({ form: NEW_ADD_FORM })).not.toContain("Start from the library");
  });

  it("fills the title, reason, kind and due day from an entry, keeps the owner, and drops only the entry on Write my own", () => {
    const typed = { ...NEW_ADD_FORM, draft: { ...NEW_ADD_FORM.draft, ownerId: 4, title: "Typed" } };
    const picked = pickTemplate(typed, ENTRY, "2026-12-21");
    expect(picked).toEqual({ ...typed, draft: { title: ENTRY.title, reason: ENTRY.reason, blocking: false, ownerId: 4, dueOn: "2027-01-04" }, templateId: 3, errors: {} });
    expect(pickTemplate(typed, { ...ENTRY, dueInDays: null }, "2026-12-21").draft.dueOn).toBe("");
    expect(pickTemplate(picked, undefined, "2026-12-21")).toEqual({ ...picked, templateId: null });
    const html = draw({ form: picked, templates: [ENTRY] });
    expect(html).toContain('value="Made-up survey report"');
    expect(html).toContain('value="2027-01-04"');
    expect(html).toMatch(/<option value="3" selected="">/);
  });

  it("sends the entry only while one is picked", () => {
    const condition = { title: "Made up", reason: "Made up", blocking: true, ownerId: null, dueOn: null };
    expect(withTemplate(condition, 3)).toEqual({ ...condition, templateId: 3 });
    expect(withTemplate(condition, null)).toEqual(condition);
    expect("templateId" in withTemplate(condition, null)).toBe(false);
  });

  it("keeps what was typed after an entry turned off, says so next to the form, and offers to add without it", () => {
    const typed = { ...pickTemplate(NEW_ADD_FORM, ENTRY, "2026-12-21"), draft: { ...NEW_ADD_FORM.draft, title: "Changed by hand", reason: "Made up" } };
    const html = draw({ form: typed, templates: [ENTRY], result: { kind: "template-turned-off" } });
    expect(html).toContain('value="Changed by hand"');
    expect(html).toContain(TEMPLATE_TURNED_OFF);
    expect(buttons(html)).toContain("Add without the library link");
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    // The last active entry went: the choice hides, the draft, the words and the button stay.
    const none = draw({ form: typed, templates: [{ ...ENTRY, active: false }], result: { kind: "template-turned-off" } });
    expect(none).not.toContain("Start from the library");
    expect(none).toContain('value="Changed by hand"');
    expect(none).toContain(TEMPLATE_TURNED_OFF);
    expect(buttons(none)).toContain("Add without the library link");
  });

  it("drops the entry after either refusal and keeps what was typed, so the next plain add sends no hidden entry", () => {
    const typed = { ...pickTemplate(NEW_ADD_FORM, ENTRY, "2026-12-21"), draft: { ...NEW_ADD_FORM.draft, title: "Changed by hand", reason: "Made up", ownerId: 4, dueOn: "2027-01-04" } };
    const turnedOff = addFormAfterAnswer(typed, { kind: "template-turned-off" });
    expect(turnedOff).toEqual({ ...typed, templateId: null });
    const refused = addFormAfterAnswer(typed, { kind: "library-refused" });
    expect(refused).toEqual({ ...typed, templateId: null, libraryOff: true });
    for (const form of [turnedOff, refused]) {
      expect(withTemplate({ title: "Changed by hand", reason: "Made up", blocking: false, ownerId: 4, dueOn: "2027-01-04" }, form.templateId)).not.toHaveProperty("templateId");
    }
    // The choice shows Write my own, with the words and the button still there.
    const html = draw({ form: turnedOff, templates: [ENTRY], result: { kind: "template-turned-off" } });
    expect(html).toMatch(/<option value="" selected="">Write my own/);
    expect(html).toContain('value="Changed by hand"');
    expect(buttons(html)).toContain("Add without the library link");
    // Any other answer leaves the form as it was.
    for (const answer of [{ kind: "unconfirmed" }, { kind: "refused", message: "Made up." }] as const) expect(addFormAfterAnswer(typed, answer)).toBe(typed);
  });

  it("hides the choice after an API without the library refused the entry, and offers to add without it", () => {
    const typed = { ...pickTemplate(NEW_ADD_FORM, ENTRY, "2026-12-21"), libraryOff: true };
    const html = draw({ form: typed, templates: [ENTRY], result: { kind: "library-refused" } });
    expect(html).not.toContain("Start from the library");
    expect(html).toContain('value="Made-up survey report"');
    expect(html).toContain(LIBRARY_REFUSED);
    expect(buttons(html)).toEqual(["Mark received", "Change owner or due date", "Mark received", "Change owner or due date", "Add without the library link", "Add condition", "Cancel"]);
    expect(draw({ form: typed, templates: [ENTRY] })).not.toContain("Add without the library link");
  });
});

const QUOTE: ClaimDocument = {
  id: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4",
  claimId: 7,
  fileName: "made-up-quote.pdf",
  contentType: "application/pdf",
  sizeBytes: 2_048,
  createdAt: "2026-12-20T10:00:00.000Z",
};
const PHOTO: ClaimDocument = { ...QUOTE, id: "1c9a2d3e-4f5b-4c6d-9e7f-8091a2b3c4d5", fileName: "made-up-photo.webp", contentType: "image/webp" };
const LINKED = { linkId: 5, documentId: QUOTE.id, fileName: QUOTE.fileName, linkedBy: "Avery Made-up", linkedOn: "2026-12-21", uploadedAt: "2026-12-20T10:00:00.000Z", sizeBytes: 2048 };
const WITH_EVIDENCE: Condition = { ...CONDITION, documents: [LINKED] };
const NO_LINKS: Condition = { ...CONDITION, documents: [] };
const documentsOf = (documents: ClaimDocument[]): DocumentList => ({ kind: "loaded", documents, uploads: true });
const linkOff = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].some((match) => match[2]?.replace(/<[^>]*>/g, "") === "Link" && / disabled=""/.test(match[1] ?? ""));
const linkForm = { kind: "link" as const, id: 9, version: 1, status: "open", documentId: "" };

describe("the evidence of a condition", () => {
  it("shows the linked documents, who linked them and when, only when the API lists them", () => {
    const html = draw({ list: loaded([WITH_EVIDENCE]) });
    for (const text of ["Evidence:", "made-up-quote.pdf", "Linked by Avery Made-up on 2026-12-21"]) expect(html).toContain(text);
    expect(draw({ list: loaded([NO_LINKS]) })).toContain(NO_EVIDENCE);
    expect(draw({ list: loaded([{ ...WITH_EVIDENCE, documents: [{ ...LINKED, linkedBy: null }] }]) })).toContain("Linked by Unknown on 2026-12-21");
    const older = draw({ list: loaded([CONDITION]) });
    expect(older).not.toContain("Evidence:");
    expect(buttons(older)).not.toContain("Link a document");
  });

  it("gives a handler and a manager Link a document and Remove on an open or received condition, never an admin", () => {
    expect(buttons(draw({ list: loaded([WITH_EVIDENCE]) }))).toEqual(["Remove", "Mark received", "Change owner or due date", "Link a document", "Add a condition"]);
    expect(buttons(draw({ allows: manager, list: loaded([{ ...WITH_EVIDENCE, status: "received" }]) }))).toContain("Link a document");
    const html = draw({ allows: admin, list: loaded([WITH_EVIDENCE]) });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain("made-up-quote.pdf");
  });

  it("keeps the links of a cleared, waived or decided condition, without a button", () => {
    for (const status of ["cleared", "waived"]) {
      const html = draw({ allows: manager, list: loaded([{ ...WITH_EVIDENCE, status }]) });
      expect(html).toContain("made-up-quote.pdf");
      expect(buttons(html)).not.toContain("Remove");
      expect(buttons(html)).not.toContain("Link a document");
    }
    const decided = draw({ allows: manager, claim: claimOf({ status: "approved", openBlockingConditions: 0 }), list: loaded([WITH_EVIDENCE]) });
    expect(decided).toContain("made-up-quote.pdf");
    expect(buttons(decided)).toEqual([]);
    const outdated = draw({ outdated: true, list: loaded([WITH_EVIDENCE]), form: linkForm, documents: documentsOf([PHOTO]) });
    expect(buttons(outdated)).toEqual([]);
    expect(outdated).not.toContain('name="documentId"');
  });

  it("offers in the link form only the documents not linked yet, with the hint, and Link off until one is chosen", () => {
    const html = draw({ list: loaded([WITH_EVIDENCE]), form: linkForm, documents: documentsOf([PHOTO, QUOTE]) });
    expect(html).toContain("Choose a document");
    expect(html).toContain(">made-up-photo.webp (uploaded");
    expect(html).not.toContain(">made-up-quote.pdf (uploaded");
    expect(html).toContain(LINK_HINT);
    expect(buttons(html)).toContain("Link");
    expect(linkOff(html)).toBe(true);
    const chosen = draw({ list: loaded([WITH_EVIDENCE]), form: { ...linkForm, documentId: PHOTO.id }, documents: documentsOf([PHOTO, QUOTE]) });
    expect(buttons(chosen)).toContain("Link");
    expect(linkOff(chosen)).toBe(false);
    expect(draw({ list: loaded([WITH_EVIDENCE]), form: { ...linkForm, documentId: PHOTO.id }, documents: documentsOf([PHOTO]), sending: 9 })).toContain("Linking…");
  });

  it("says to upload first, that everything is linked, that the documents are loading or failed, with only Cancel", () => {
    const only = (documents: DocumentList | undefined, condition: Condition) => draw({ list: loaded([condition]), form: linkForm, documents });
    expect(only(documentsOf([]), NO_LINKS)).toContain(UPLOAD_FIRST);
    expect(only(documentsOf([QUOTE]), WITH_EVIDENCE)).toContain(ALL_LINKED);
    expect(only(undefined, NO_LINKS)).toContain("Loading…");
    expect(only({ kind: "failed" }, NO_LINKS)).toContain(DOCUMENTS_FAILED);
    for (const documents of [documentsOf([]), undefined, { kind: "failed" as const }]) {
      const html = only(documents, NO_LINKS);
      expect(buttons(html).filter((text) => text !== "Remove")).toEqual(["Cancel", "Add a condition"]);
      expect(html).not.toContain('name="documentId"');
    }
  });

  it("allows links only where the API lists them, on an open or received condition, with the right permission", () => {
    expect(linksAllowed(NO_LINKS, handler)).toBe(true);
    expect(linksAllowed({ ...NO_LINKS, status: "received" }, manager)).toBe(true);
    expect(linksAllowed(NO_LINKS, admin)).toBe(false);
    expect(linksAllowed(CONDITION, manager)).toBe(false);
    for (const status of ["cleared", "waived", "on_hold"]) expect(linksAllowed({ ...NO_LINKS, status }, manager)).toBe(false);
    expect(formAllowed(linkForm, [NO_LINKS], handler, true)).toBe(true);
    expect(formAllowed(linkForm, [NO_LINKS], admin, true)).toBe(false);
    expect(formAllowed(linkForm, [NO_LINKS], handler, false)).toBe(false);
    expect(formAllowed(linkForm, [{ ...NO_LINKS, status: "cleared" }], manager, true)).toBe(false);
    expect(formAllowed(linkForm, [], handler, true)).toBe(false);
  });

  it("chooses from the claim's own documents only, leaving out the linked ones, and fails on another claim's", () => {
    expect(documentChoices(undefined, 7, WITH_EVIDENCE)).toBe("loading");
    for (const kind of ["failed", "signed-out", "not-available"] as const) expect(documentChoices({ kind }, 7, WITH_EVIDENCE)).toBe("failed");
    expect(documentChoices(documentsOf([PHOTO, QUOTE]), 7, WITH_EVIDENCE)).toEqual([PHOTO]);
    expect(documentChoices(documentsOf([PHOTO, QUOTE]), 7, NO_LINKS)).toEqual([PHOTO, QUOTE]);
    expect(documentChoices(documentsOf([PHOTO, { ...QUOTE, claimId: 8 }]), 7, NO_LINKS)).toBe("failed");
  });

  it("tells apart files of one name by when each was uploaded and its size, in the list and in the choice", () => {
    expect(fileDetails("2026-12-20T10:00:00.000Z", 2048)).toBe("uploaded 20 Dec 2026, 10:00 UTC, 2 KB");
    expect(draw({ list: loaded([WITH_EVIDENCE]) })).toContain("uploaded 20 Dec 2026, 10:00 UTC, 2 KB. Linked by Avery Made-up on 2026-12-21");
    const twin = { ...PHOTO, id: "2d0b3e4f-5a6c-4d7e-8f90-a1b2c3d4e5f6", fileName: QUOTE.fileName, createdAt: "2026-12-21T09:30:00.000Z", sizeBytes: 5 * 1024 * 1024 };
    const html = draw({ list: loaded([NO_LINKS]), form: linkForm, documents: documentsOf([twin, QUOTE]) });
    expect(html).toContain("made-up-quote.pdf (uploaded 21 Dec 2026, 09:30 UTC, 5.0 MB)</option>");
    expect(html).toContain("made-up-quote.pdf (uploaded 20 Dec 2026, 10:00 UTC, 2 KB)</option>");
  });

  it("loads the documents to choose from again after an upload, only while a link form is open", () => {
    expect(asksDocumentsAgain(linkForm, 0, 1)).toBe(true);
    expect(asksDocumentsAgain(linkForm, 1, 1)).toBe(false);
    expect(asksDocumentsAgain(undefined, 0, 1)).toBe(false);
    expect(asksDocumentsAgain(NEW_ADD_FORM, 0, 1)).toBe(false);
  });

  it("takes away only the evidence's controls after a 404 of a link or removal, keeping the links and every other action", () => {
    const result = { kind: "evidence-not-available" as const };
    const html = draw({ list: loaded([WITH_EVIDENCE]), evidenceOff: true, result });
    expect(buttons(html)).toEqual(["Mark received", "Change owner or due date", "Add a condition"]);
    expect(html).toContain("made-up-quote.pdf");
    expect(html).toContain(EVIDENCE_NOT_AVAILABLE);
    expect(conditionWrites(claimOf(), result)).toBe(true);
    const open = draw({ list: loaded([WITH_EVIDENCE]), evidenceOff: true, form: linkForm, documents: documentsOf([PHOTO]) });
    expect(open).not.toContain('name="documentId"');
  });

  it("closes a link form whose condition changed version or status", () => {
    expect(formAfterList(linkForm, [NO_LINKS])).toEqual({ form: linkForm, stale: false });
    expect(formAfterList(linkForm, [{ ...NO_LINKS, version: 2 }])).toEqual({ form: undefined, stale: true });
  });
});
