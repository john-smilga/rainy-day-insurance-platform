import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Claim } from "./claims";
import { type Condition, CONDITION_CHANGED, CONDITIONS_NOT_AVAILABLE, type ConditionPermission } from "./conditions";
import {
  ALL_CLEARED,
  CONDITION_CHANGED_WHILE_EDITING,
  CONDITIONS_FAILED,
  CONDITIONS_NOT_AVAILABLE_YET,
  CONDITIONS_NOT_RELOADED,
  CONDITIONS_OUTDATED,
  CONDITIONS_READ_ONLY,
  ConditionsArea,
  type ConditionsAreaProps,
  conditionSummary,
  conditionWrites,
  formAfterList,
  formAllowed,
  outdatedAfterLoad,
  retryReloadsClaim,
  NO_CONDITIONS,
  readConditionForm,
  withCondition,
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
      onSave={() => undefined}
      onMove={() => undefined}
      onWaive={() => undefined}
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
    const html = draw({ form: { kind: "add", errors: { title: "Enter a title." } }, result: { kind: "refused", message: "Choose a later day.", field: "dueOn" } });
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
    expect(draw({ outdated: true, form: { kind: "add", errors: {} } })).not.toContain('name="title"');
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
    expect(draw({ allows: admin, form: { kind: "add", errors: {} } })).not.toContain('name="title"');
    expect(draw({ allows: admin, form: { kind: "change", id: 9, version: 1, status: "open", ownerId: 4, dueOn: "" } })).not.toContain('name="dueOn"');
    expect(draw({ allows: handler, form: { kind: "waive", id: 9, version: 1, status: "open", note: "" } })).not.toContain("Why is it waived?");
    expect(draw({ claim: claimOf({ status: "approved", decidedOn: "2026-12-20" }), allows: manager, form: { kind: "add", errors: {} } })).not.toContain('name="title"');
    expect(draw({ result: { kind: "not-available" }, form: { kind: "add", errors: {} } })).not.toContain('name="title"');
  });

  it("tells apart two possible owners of the same name by their role and id", () => {
    const twins = [
      { id: 3, name: "Sam Made-up", role: "handler" },
      { id: 5, name: "Sam Made-up", role: "adjuster" },
      { id: 4, name: "Morgan Made-up", role: "adjuster" },
    ];
    const html = draw({ list: { kind: "loaded", conditions: [CONDITION], owners: twins }, form: { kind: "add", errors: {} } });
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
    expect(formAfterList({ kind: "add", errors: {} }, [])).toEqual({ form: { kind: "add", errors: {} }, stale: false });
  });

  it("allow a form only with the right permission, a claim that may change and, for a change or waiver, its condition", () => {
    const add = { kind: "add" as const, errors: {} };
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

  it("reads the add form, with an unticked box as not blocking and no owner as nobody", () => {
    const form = new FormData();
    form.set("title", "Police report");
    form.set("reason", "Needed.");
    form.set("ownerId", "");
    form.set("dueOn", "");
    expect(readConditionForm(form)).toEqual({ title: "Police report", reason: "Needed.", blocking: false, ownerId: null, dueOn: "" });
    form.set("blocking", "on");
    form.set("ownerId", "4");
    expect(readConditionForm(form)).toMatchObject({ blocking: true, ownerId: 4 });
  });
});
