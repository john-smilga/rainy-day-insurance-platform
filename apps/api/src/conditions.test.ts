import { describe, expect, it, vi } from "vitest";
import type { Claim, ClaimStore } from "./claims.js";
import type { ConditionTemplate } from "./condition-library.js";
import type { TemplateStore } from "./condition-library-store.js";
import type { ConditionStore } from "./condition-store.js";
import {
  answerConditionAdding,
  answerConditionChange,
  answerConditionList,
  answerConditionMove,
  answerLinking,
  answerUnlinking,
  type Condition,
  CONDITION_MOVES,
  CONDITION_STATUSES,
  moveFor,
  readConditionChange,
  readConditionMove,
  readLink,
  readNewCondition,
} from "./conditions.js";
import { type FindOrganisation, LARGEST_ID, type Membership } from "./organisations.js";

const UMBRELLA = { id: 1, name: "Umbrella & Sons" };

/** The made-up people of organisation 1. */
const MEMBERS: Record<string, Membership> = {
  "avery@example.com": { ...UMBRELLA, role: "handler", personId: 3 },
  "morgan@example.com": { ...UMBRELLA, role: "adjuster", personId: 4 },
  "jordan@example.com": { ...UMBRELLA, role: "manager", personId: 1 },
  "quinn@example.com": { ...UMBRELLA, role: "admin", personId: 5 },
};
const find: FindOrganisation = async (email) => MEMBERS[email];

const TODAY = "2026-12-21";
const now = () => new Date(`${TODAY}T10:00:00Z`);

const CLAIM: Claim = {
  id: 4,
  policyNumber: "RD-00000004",
  product: "home",
  holderName: "Ada Rainwater",
  description: "Water came through the roof",
  status: "open",
  amountCents: 12_345,
  reportedOn: "2026-07-12",
  channel: "web",
  decidedOn: null,
  decidedBy: null,
  decisionNote: null,
  filedBy: "Avery Example",
  filedById: 3,
  owner: null,
  ownerId: null,
  assignedBy: null,
  assignedOn: null,
  incidentOn: "2026-07-10",
  incidentPlace: "14 Puddle Lane, Drizzleton",
  cause: "theft",
  detailsVersion: 1,
  coverLimitCents: 25_000_000,
  deductibleCents: 100_000,
  assignBy: "2026-07-14",
  decideBy: "2026-08-02",
  stage: "filed",
  openBlockingConditions: 1,
};

const DECIDED: Claim = { ...CLAIM, status: "rejected", decidedOn: "2026-07-20", decidedBy: "Morgan Example", stage: "decided" };

const CONDITION: Condition = {
  id: 9,
  claimId: 4,
  title: "Police report",
  reason: "A theft is paid only with the report of the police.",
  blocking: true,
  status: "open",
  statusNote: null,
  ownerId: 4,
  owner: "Morgan Example",
  dueOn: "2026-12-28",
  createdBy: "Avery Example",
  createdOn: "2026-12-20",
  version: 1,
  templateId: null,
  documents: [],
};

const DOCUMENT_ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const LINKED = { linkId: 5, documentId: DOCUMENT_ID, fileName: "made-up-report.pdf", linkedBy: "Avery Example", linkedOn: "2026-12-21", uploadedAt: "2026-12-20T10:00:00.000Z", sizeBytes: 2048 };

const OWNERS = [
  { id: 1, name: "Jordan Example", role: "manager" as const },
  { id: 3, name: "Avery Example", role: "handler" as const },
  { id: 4, name: "Morgan Example", role: "adjuster" as const },
];

type Setup = {
  written?: Condition;
  claim?: Claim | undefined;
  stored?: Condition | undefined;
  count?: number;
  template?: ConditionTemplate | undefined;
  link?: { removed: boolean } | undefined;
  hasDocument?: boolean;
};

const ENTRY: ConditionTemplate = { id: 3, title: "Police report", reason: "Needed for a theft.", blocking: true, dueInDays: 14, active: true, version: 1 };

/** Stores whose write gives `written`, whose claim 4 is `claim` and whose condition 9 is `stored`, noting the order of calls. */
function partsOf(setup: Setup = {}) {
  const { written, count = 1 } = setup;
  // Given as undefined, they stay undefined: no such claim, or no such condition.
  const claim = "claim" in setup ? setup.claim : CLAIM;
  const stored = "stored" in setup ? setup.stored : CONDITION;
  const template = "template" in setup ? setup.template : ENTRY;
  const link = "link" in setup ? setup.link : { removed: false };
  const { hasDocument = true } = setup;
  const order: string[] = [];
  const noted =
    <T,>(name: string, value: T) =>
    async () => {
      order.push(name);
      return value;
    };
  const claims: ClaimStore = {
    list: vi.fn(noted("claims.list", [])),
    find: vi.fn(noted("claims.find", claim)),
    file: vi.fn(noted("file", undefined)),
    decide: vi.fn(noted("decide", undefined)),
    owners: vi.fn(noted("claims.owners", [])),
    findOwner: vi.fn(noted("findOwner", undefined)),
    take: vi.fn(noted("take", undefined)),
    assign: vi.fn(noted("assign", undefined)),
    editDetails: vi.fn(noted("editDetails", undefined)),
    moveStage: vi.fn(noted("moveStage", undefined)),
  };
  const conditions: ConditionStore = {
    list: vi.fn(noted("list", Array.from({ length: count }, (_, index) => ({ ...CONDITION, id: index + 1 })))),
    find: vi.fn(noted("find", stored)),
    owners: vi.fn(noted("owners", OWNERS)),
    add: vi.fn(noted("add", written)),
    change: vi.fn(noted("change", written)),
    move: vi.fn(noted("move", written)),
    link: vi.fn(noted("link", written)),
    unlink: vi.fn(noted("unlink", written)),
    findLink: vi.fn(noted("findLink", link)),
    hasDocument: vi.fn(noted("hasDocument", hasDocument)),
  };
  const templates: TemplateStore = {
    list: vi.fn(noted("templates.list", [])),
    find: vi.fn(noted("templates.find", template)),
    add: vi.fn(noted("templates.add", undefined)),
    change: vi.fn(noted("templates.change", undefined)),
    count: vi.fn(noted("templates.count", 0)),
    titleTaken: vi.fn(noted("templates.titleTaken", false)),
  };
  return { parts: { find, claims, conditions, templates }, claims, conditions, templates, order };
}

const error = (status: number, code: string, field?: string) => ({ status, body: { error: expect.objectContaining(field === undefined ? { code } : { code, field }) } });

/** A membership read that gives the person first, then `later`. */
function changingFind(email: string, later: Membership | undefined) {
  let asked = 0;
  const changing: FindOrganisation = async () => {
    asked += 1;
    return asked === 1 ? MEMBERS[email] : later;
  };
  return { changing, asked: () => asked };
}

describe("the statuses and their moves", () => {
  it("are these four statuses", () => {
    expect(CONDITION_STATUSES).toEqual(["open", "received", "cleared", "waived"]);
  });

  it("are exactly these moves, each with its permission, and a note only to waive", () => {
    expect(CONDITION_MOVES).toEqual([
      { from: "open", to: "received", permission: "conditions.manage", needsNote: false },
      { from: "received", to: "open", permission: "conditions.manage", needsNote: false },
      { from: "open", to: "cleared", permission: "conditions.clear", needsNote: false },
      { from: "received", to: "cleared", permission: "conditions.clear", needsNote: false },
      { from: "cleared", to: "open", permission: "conditions.clear", needsNote: false },
      { from: "open", to: "waived", permission: "conditions.waive", needsNote: true },
      { from: "received", to: "waived", permission: "conditions.waive", needsNote: true },
      { from: "waived", to: "open", permission: "conditions.waive", needsNote: false },
    ]);
  });

  it("never moves a cleared or waived one anywhere but back to open", () => {
    expect(moveFor("cleared", "received")).toBeUndefined();
    expect(moveFor("cleared", "waived")).toBeUndefined();
    expect(moveFor("waived", "cleared")).toBeUndefined();
    expect(moveFor("received", "cleared")).toMatchObject({ permission: "conditions.clear" });
  });
});

describe("readNewCondition", () => {
  const body = { title: "Police report", reason: "Needed for a theft.", blocking: true };

  it("takes a right body, trimmed, with no owner and no due date when they are missing", () => {
    expect(readNewCondition({ ...body, title: "  Police report  " }, TODAY)).toEqual({ ok: true, condition: { ...body, ownerId: null, dueOn: null, templateId: null } });
    expect(readNewCondition({ ...body, ownerId: 4, dueOn: TODAY }, TODAY)).toEqual({ ok: true, condition: { ...body, ownerId: 4, dueOn: TODAY, templateId: null } });
    expect(readNewCondition({ ...body, templateId: 3 }, TODAY)).toMatchObject({ ok: true, condition: { templateId: 3 } });
    expect(readNewCondition({ ...body, blocking: false, ownerId: null, dueOn: null }, TODAY)).toMatchObject({ ok: true, condition: { blocking: false, ownerId: null, dueOn: null } });
  });

  it("refuses a key of another name, without a field", () => {
    const read = readNewCondition({ ...body, status: "cleared" }, TODAY);
    expect(read).toMatchObject({ ok: false, answer: { status: 400 } });
    expect(read.ok ? undefined : read.answer.body.error.field).toBeUndefined();
  });

  it.each([
    ["title", { ...body, title: undefined }],
    ["title", { ...body, title: "   " }],
    ["title", { ...body, title: "x".repeat(121) }],
    ["reason", { ...body, reason: "" }],
    ["reason", { ...body, reason: "x".repeat(1_001) }],
    ["blocking", { title: "Police report", reason: "Needed." }],
    ["blocking", { ...body, blocking: "yes" }],
    ["ownerId", { ...body, ownerId: 0 }],
    ["ownerId", { ...body, ownerId: -1 }],
    ["ownerId", { ...body, ownerId: 1.5 }],
    ["ownerId", { ...body, ownerId: LARGEST_ID + 1 }],
    ["ownerId", { ...body, ownerId: "4" }],
    ["dueOn", { ...body, dueOn: "2026-13-01" }],
    ["dueOn", { ...body, dueOn: "2026-12-20" }],
    ["dueOn", { ...body, dueOn: "2101-01-01" }],
    ["templateId", { ...body, templateId: 0 }],
    ["templateId", { ...body, templateId: 1.5 }],
    ["templateId", { ...body, templateId: null }],
    ["templateId", { ...body, templateId: "3" }],
    ["templateId", { ...body, templateId: LARGEST_ID + 1 }],
  ])("refuses a wrong %s with its own message", (field, sent) => {
    const read = readNewCondition(sent, TODAY);
    expect(read).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field } } } });
  });

  it("counts in code points, so an emoji is one character, and refuses a null character with its message", () => {
    expect(readNewCondition({ ...body, title: "\u{1F327}".repeat(120) }, TODAY).ok).toBe(true);
    expect(readNewCondition({ ...body, title: "\u{1F327}".repeat(121) }, TODAY).ok).toBe(false);
    expect(readNewCondition({ ...body, reason: "made\u0000up" }, TODAY)).toMatchObject({
      ok: false,
      answer: { body: { error: { field: "reason", message: "Remove the null character from this text." } } },
    });
  });

  it("takes a due date of today and of the last day, and none after", () => {
    expect(readNewCondition({ ...body, dueOn: TODAY }, TODAY).ok).toBe(true);
    expect(readNewCondition({ ...body, dueOn: "2100-12-31" }, TODAY).ok).toBe(true);
  });
});

describe("readConditionChange", () => {
  it("takes one or both of the owner and the due date, null emptying them", () => {
    expect(readConditionChange({ version: 2, ownerId: 3 }, TODAY)).toEqual({ ok: true, version: 2, change: { ownerId: 3 } });
    expect(readConditionChange({ version: 2, ownerId: null, dueOn: null }, TODAY)).toEqual({ ok: true, version: 2, change: { ownerId: null, dueOn: null } });
  });

  it("refuses neither of them, and a missing or wrong version", () => {
    expect(readConditionChange({ version: 2 }, TODAY)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { message: "Change the owner or the due date." } } } });
    for (const version of [undefined, 0, -1, 1.5, LARGEST_ID + 1, "2"]) {
      expect(readConditionChange({ version, ownerId: 3 }, TODAY)).toMatchObject({ ok: false, answer: { body: { error: { field: "version" } } } });
    }
  });

  it("refuses a due date in the past, and a key of another name", () => {
    expect(readConditionChange({ version: 2, dueOn: "2026-12-20" }, TODAY)).toMatchObject({ ok: false, answer: { body: { error: { field: "dueOn" } } } });
    expect(readConditionChange({ version: 2, ownerId: 3, title: "Made up" }, TODAY)).toMatchObject({ ok: false, answer: { status: 400 } });
  });
});

describe("readConditionMove", () => {
  it("takes a move with its version, and an optional note", () => {
    expect(readConditionMove({ status: "received", currentStatus: "open", version: 1 })).toEqual({ ok: true, move: CONDITION_MOVES[0], version: 1, note: null });
    expect(readConditionMove({ status: "waived", currentStatus: "open", version: 3, note: "  Made-up reason  " })).toMatchObject({ ok: true, version: 3, note: "Made-up reason" });
  });

  it("refuses the same status twice with 400, and a pair that is not a move with 422", () => {
    expect(readConditionMove({ status: "open", currentStatus: "open", version: 1 })).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "status" } } } });
    expect(readConditionMove({ status: "received", currentStatus: "cleared", version: 1 })).toMatchObject({
      ok: false,
      answer: { status: 422, body: { error: { code: "condition_move_not_allowed" } } },
    });
  });

  it.each([undefined, "", "   ", "\t\n "])("refuses a waiver with the note %j", (note) => {
    expect(readConditionMove({ status: "waived", currentStatus: "received", version: 1, note })).toMatchObject({
      ok: false,
      answer: { status: 400, body: { error: { field: "note", message: "Say why the condition is waived." } } },
    });
  });

  it("refuses a note that is too long, or holds a null character", () => {
    expect(readConditionMove({ status: "waived", currentStatus: "open", version: 1, note: "x".repeat(1_001) })).toMatchObject({ ok: false, answer: { body: { error: { field: "note" } } } });
    expect(readConditionMove({ status: "waived", currentStatus: "open", version: 1, note: "\u{1F327}".repeat(1_000) }).ok).toBe(true);
    expect(readConditionMove({ status: "waived", currentStatus: "open", version: 1, note: "made\u0000up" })).toMatchObject({
      ok: false,
      answer: { body: { error: { field: "note", message: "Remove the null character from this text." } } },
    });
  });

  it("answers a status not in the list with the statuses of a condition, never those of a claim", () => {
    for (const [sent, field] of [
      [{ status: "approved", currentStatus: "open", version: 1 }, "status"],
      [{ status: "received", currentStatus: "in review", version: 1 }, "currentStatus"],
    ] as const) {
      expect(readConditionMove(sent)).toMatchObject({
        ok: false,
        answer: { status: 400, body: { error: { field, message: "Choose one of: open, received, cleared, waived." } } },
      });
    }
  });

  it("refuses a key of another name, without a field, and a missing version", () => {
    const read = readConditionMove({ status: "received", currentStatus: "open", version: 1, ownerId: 3 });
    expect(read.ok ? undefined : read.answer.body.error.field).toBeUndefined();
    expect(readConditionMove({ status: "received", currentStatus: "open" })).toMatchObject({ ok: false, answer: { body: { error: { field: "version" } } } });
  });
});

describe("answerConditionList", () => {
  it.each(["avery@example.com", "morgan@example.com", "jordan@example.com"])("gives %s the conditions and the people who may own one", async (email) => {
    const { parts } = partsOf();
    const answer = await answerConditionList(email, "1", "4", parts);
    expect(answer).toEqual({ status: 200, body: { data: [{ ...CONDITION, id: 1 }], owners: OWNERS } });
    expect(parts.conditions.owners).toHaveBeenCalledWith(1, ["handler", "adjuster", "manager"]);
  });

  it("gives an admin the conditions without anyone to choose, and never asks for them", async () => {
    const { parts } = partsOf();
    expect(await answerConditionList("quinn@example.com", "1", "4", parts)).toEqual({ status: 200, body: { data: [{ ...CONDITION, id: 1 }], owners: [] } });
    expect(parts.conditions.owners).not.toHaveBeenCalled();
  });

  it("answers 404 for another organisation, an id that is not one, and a claim that is not there", async () => {
    for (const [organisationId, claimId, claim] of [
      ["2", "4", CLAIM],
      ["1", "4x", CLAIM],
      ["1", "4", undefined],
    ] as const) {
      const { parts } = partsOf({ claim });
      expect(await answerConditionList("avery@example.com", organisationId, claimId, parts)).toMatchObject(error(404, "not_found"));
      expect(parts.conditions.list).not.toHaveBeenCalled();
    }
  });
});

describe("answerConditionAdding", () => {
  const body = { title: "Police report", reason: "Needed for a theft.", blocking: true, ownerId: 4, dueOn: "2026-12-28" };

  it("adds it with the organisation, the claim, the roles that may add and own, and the person", async () => {
    const { parts } = partsOf({ written: CONDITION });
    expect(await answerConditionAdding("avery@example.com", "1", "4", body, parts, now)).toEqual({ status: 201, body: CONDITION });
    const roles = ["handler", "adjuster", "manager"];
    expect(parts.conditions.add).toHaveBeenCalledWith(
      1,
      4,
      { title: "Police report", reason: "Needed for a theft.", blocking: true, ownerId: 4, dueOn: "2026-12-28", templateId: null },
      "avery@example.com",
      roles,
      roles,
      { kind: "person", personId: 3 },
    );
  });

  it("adds it from a library entry with the values as sent, and never looks the entry up when the add went through", async () => {
    const { parts, templates } = partsOf({ written: { ...CONDITION, templateId: 3 } });
    const answer = await answerConditionAdding("avery@example.com", "1", "4", { ...body, title: "Police report, the made-up one", templateId: 3 }, parts, now);
    expect(answer).toEqual({ status: 201, body: { ...CONDITION, templateId: 3 } });
    expect(parts.conditions.add).toHaveBeenCalledWith(1, 4, expect.objectContaining({ title: "Police report, the made-up one", templateId: 3 }), expect.anything(), expect.anything(), expect.anything(), expect.anything());
    expect(templates.find).not.toHaveBeenCalled();
  });

  it("answers an entry turned off, of another organisation or missing with unknown_template, after the owner", async () => {
    for (const template of [{ ...ENTRY, active: false }, undefined]) {
      const { parts, templates } = partsOf({ count: 1, template });
      expect(await answerConditionAdding("avery@example.com", "1", "4", { ...body, templateId: 3 }, parts, now)).toMatchObject(error(422, "unknown_template"));
      expect(templates.find).toHaveBeenCalledWith(1, 3);
    }
    const { parts } = partsOf({ count: 1, template: undefined });
    expect(await answerConditionAdding("avery@example.com", "1", "4", { ...body, ownerId: 99, templateId: 3 }, parts, now)).toMatchObject(error(422, "unknown_condition_owner"));
    // An active entry of the organisation leaves the membership read again to say why.
    const active = partsOf({ count: 1 });
    expect(await answerConditionAdding("avery@example.com", "1", "4", { ...body, templateId: 3 }, active.parts, now)).toMatchObject(error(403, "no_organisation"));
  });

  it.each([
    ["another organisation", "avery@example.com", "2", "4", body, 404, "not_found"],
    ["an admin", "quinn@example.com", "1", "4", body, 403, "not_permitted"],
    ["an id that is not one", "avery@example.com", "1", "0", body, 404, "not_found"],
    ["a wrong body", "avery@example.com", "1", "4", { ...body, title: "" }, 400, "bad_request"],
    ["a due date yesterday", "avery@example.com", "1", "4", { ...body, dueOn: "2026-12-20" }, 400, "bad_request"],
  ])("answers %s before the store", async (_name, email, organisationId, claimId, sent, status, code) => {
    const { parts, order } = partsOf();
    expect(await answerConditionAdding(email, organisationId, claimId, sent, parts, now)).toMatchObject(error(status, code));
    expect(order).toEqual([]);
  });

  it("says why nothing was added, in order: no claim, a decided claim, the most conditions, an owner who may not own one", async () => {
    const cases: [Setup, typeof body, number, string][] = [
      [{ claim: undefined }, body, 404, "not_found"],
      [{ claim: DECIDED, count: 50 }, { ...body, ownerId: 99 }, 409, "already_decided"],
      [{ count: 50 }, { ...body, ownerId: 99 }, 422, "too_many_conditions"],
      [{ count: 3 }, { ...body, ownerId: 99 }, 422, "unknown_condition_owner"],
    ];
    for (const [setup, sent, status, code] of cases) {
      const { parts } = partsOf(setup);
      expect(await answerConditionAdding("avery@example.com", "1", "4", sent, parts, now)).toMatchObject(error(status, code));
    }
  });

  it("answers a person removed or without the permission a moment ago from the membership read again", async () => {
    for (const [later, code] of [
      [undefined, "no_organisation"],
      [{ ...UMBRELLA, role: "admin", personId: 3 }, "not_permitted"],
    ] as const) {
      const { changing, asked } = changingFind("avery@example.com", later);
      const { parts } = partsOf({ count: 1 });
      expect(await answerConditionAdding("avery@example.com", "1", "4", body, { ...parts, find: changing }, now)).toMatchObject(error(403, code));
      expect(asked()).toBe(2);
    }
  });
});

describe("answerConditionChange", () => {
  const body = { version: 1, ownerId: 3 };

  it("changes it with the organisation, the claim, the condition, the version, the roles and the person", async () => {
    const changed = { ...CONDITION, ownerId: 3, owner: "Avery Example", version: 2 };
    const { parts, order } = partsOf({ written: changed });
    expect(await answerConditionChange("avery@example.com", "1", "4", "9", body, parts, now)).toEqual({ status: 200, body: changed });
    const roles = ["handler", "adjuster", "manager"];
    expect(parts.conditions.change).toHaveBeenCalledWith(1, 4, 9, { ownerId: 3 }, 1, "avery@example.com", roles, roles, { kind: "person", personId: 3 });
    expect(order).toEqual(["change"]);
  });

  it.each([
    ["another organisation", "avery@example.com", "2", "9", body, 404, "not_found"],
    ["an admin", "quinn@example.com", "1", "9", body, 403, "not_permitted"],
    ["a condition id that is not one", "avery@example.com", "1", "nine", body, 404, "not_found"],
    ["neither field", "avery@example.com", "1", "9", { version: 1 }, 400, "bad_request"],
  ])("answers %s before the store", async (_name, email, organisationId, conditionId, sent, status, code) => {
    const { parts, order } = partsOf();
    expect(await answerConditionChange(email, organisationId, "4", conditionId, sent, parts, now)).toMatchObject(error(status, code));
    expect(order).toEqual([]);
  });

  it("says why nothing changed, in order: no condition, a decided claim, another version, an owner who may not own one", async () => {
    const cases: [Setup, object, number, string][] = [
      [{ stored: undefined }, body, 404, "not_found"],
      [{ claim: DECIDED, stored: { ...CONDITION, version: 2 } }, body, 409, "already_decided"],
      [{ stored: { ...CONDITION, version: 2 } }, { version: 1, ownerId: 99 }, 409, "condition_changed"],
      [{}, { version: 1, ownerId: 99 }, 422, "unknown_condition_owner"],
    ];
    for (const [setup, sent, status, code] of cases) {
      const { parts } = partsOf(setup);
      expect(await answerConditionChange("avery@example.com", "1", "4", "9", sent, parts, now)).toMatchObject(error(status, code));
    }
  });

  it("answers the condition as it is when nothing differs, after reading the membership again", async () => {
    const { changing, asked } = changingFind("avery@example.com", MEMBERS["avery@example.com"]);
    const { parts } = partsOf();
    expect(await answerConditionChange("avery@example.com", "1", "4", "9", { version: 1, ownerId: 4, dueOn: "2026-12-28" }, { ...parts, find: changing }, now)).toEqual({
      status: 200,
      body: CONDITION,
    });
    expect(asked()).toBe(2);
  });

  it("never answers the condition to a person removed a moment ago, nor to one whose role lost the permission", async () => {
    for (const [later, code] of [
      [undefined, "no_organisation"],
      [{ ...UMBRELLA, role: "admin", personId: 3 }, "not_permitted"],
    ] as const) {
      const { changing } = changingFind("avery@example.com", later);
      const { parts } = partsOf();
      const answer = await answerConditionChange("avery@example.com", "1", "4", "9", { version: 1, ownerId: 4 }, { ...parts, find: changing }, now);
      expect(answer).toMatchObject(error(403, code));
      expect(JSON.stringify(answer)).not.toContain("Police report");
    }
  });
});

describe("answerConditionMove", () => {
  const received = { status: "received", currentStatus: "open", version: 1 };

  it("moves it with the organisation, the claim, the condition, the move, the version, the note, the roles of its permission and the person", async () => {
    const moved = { ...CONDITION, status: "received", version: 2 };
    const { parts } = partsOf({ written: moved });
    expect(await answerConditionMove("avery@example.com", "1", "4", "9", received, parts)).toEqual({ status: 200, body: moved });
    expect(parts.conditions.move).toHaveBeenCalledWith(1, 4, 9, CONDITION_MOVES[0], 1, null, "avery@example.com", ["handler", "adjuster", "manager"], { kind: "person", personId: 3 });
  });

  it("gives a clear the roles that clear, and a waiver its note and the manager's role", async () => {
    const { parts } = partsOf({ written: CONDITION });
    await answerConditionMove("morgan@example.com", "1", "4", "9", { status: "cleared", currentStatus: "open", version: 1 }, parts);
    expect(parts.conditions.move).toHaveBeenLastCalledWith(1, 4, 9, moveFor("open", "cleared"), 1, null, "morgan@example.com", ["adjuster", "manager"], { kind: "person", personId: 4 });
    await answerConditionMove("jordan@example.com", "1", "4", "9", { status: "waived", currentStatus: "open", version: 1, note: "Made-up reason" }, parts);
    expect(parts.conditions.move).toHaveBeenLastCalledWith(1, 4, 9, moveFor("open", "waived"), 1, "Made-up reason", "jordan@example.com", ["manager"], { kind: "person", personId: 1 });
  });

  it.each([
    ["another organisation", "avery@example.com", "2", received, 404, "not_found"],
    ["an admin", "quinn@example.com", "1", received, 403, "not_permitted"],
    ["a handler clearing", "avery@example.com", "1", { status: "cleared", currentStatus: "open", version: 1 }, 403, "not_permitted"],
    ["a handler waiving", "avery@example.com", "1", { status: "waived", currentStatus: "open", version: 1, note: "Made up" }, 403, "not_permitted"],
    ["an adjuster waiving", "morgan@example.com", "1", { status: "waived", currentStatus: "open", version: 1, note: "Made up" }, 403, "not_permitted"],
    ["an adjuster reopening a waived one", "morgan@example.com", "1", { status: "open", currentStatus: "waived", version: 1 }, 403, "not_permitted"],
    ["a pair that is not a move", "jordan@example.com", "1", { status: "received", currentStatus: "cleared", version: 1 }, 422, "condition_move_not_allowed"],
    ["a waiver without a note", "jordan@example.com", "1", { status: "waived", currentStatus: "open", version: 1 }, 400, "bad_request"],
  ])("answers %s before the store", async (_name, email, organisationId, sent, status, code) => {
    const { parts, order } = partsOf();
    expect(await answerConditionMove(email, organisationId, "4", "9", sent, parts)).toMatchObject(error(status, code));
    expect(order).toEqual([]);
  });

  it("says why nothing moved, in order: no condition, a decided claim, another version, another status", async () => {
    const cases: [Setup, number, string][] = [
      [{ stored: undefined }, 404, "not_found"],
      [{ claim: DECIDED, stored: { ...CONDITION, version: 2 } }, 409, "already_decided"],
      [{ stored: { ...CONDITION, version: 2 } }, 409, "condition_changed"],
      [{ stored: { ...CONDITION, status: "received" } }, 409, "condition_changed"],
    ];
    for (const [setup, status, code] of cases) {
      const { parts, order } = partsOf(setup);
      expect(await answerConditionMove("avery@example.com", "1", "4", "9", received, parts)).toMatchObject(error(status, code));
      expect(order[0]).toBe("move");
    }
  });

  it("never answers the condition to a person removed a moment ago, nor to one whose role lost the permission", async () => {
    for (const [later, code] of [
      [undefined, "no_organisation"],
      [{ ...UMBRELLA, role: "admin", personId: 3 }, "not_permitted"],
    ] as const) {
      const { changing, asked } = changingFind("avery@example.com", later);
      const { parts } = partsOf();
      expect(await answerConditionMove("avery@example.com", "1", "4", "9", received, { ...parts, find: changing })).toMatchObject(error(403, code));
      expect(asked()).toBe(2);
    }
  });
});

describe("readLink", () => {
  it("takes the id of a document, in lowercase", () => {
    expect(readLink({ documentId: DOCUMENT_ID })).toEqual({ ok: true, documentId: DOCUMENT_ID });
    expect(readLink({ documentId: DOCUMENT_ID.toUpperCase() })).toEqual({ ok: true, documentId: DOCUMENT_ID });
  });

  it("refuses an id that is not a uuid, or none, with the field, and a key of another name without one", () => {
    for (const body of [{ documentId: "made-up" }, { documentId: 5 }, {}, undefined]) {
      expect(readLink(body)).toMatchObject({ ok: false, answer: error(400, "bad_request", "documentId") });
    }
    const extra = readLink({ documentId: DOCUMENT_ID, colour: "made-up" });
    expect(extra).toMatchObject({ ok: false, answer: error(400, "bad_request") });
    expect(extra.ok ? undefined : extra.answer.body.error.field).toBeUndefined();
  });
});

describe("answerLinking", () => {
  const body = { documentId: DOCUMENT_ID };

  it("links it with the organisation, the claim, the condition, the document, the roles that manage and the person", async () => {
    const linked = { ...CONDITION, status: "received", version: 2, documents: [LINKED] };
    const { parts } = partsOf({ written: linked });
    expect(await answerLinking("avery@example.com", "1", "4", "9", body, parts)).toEqual({ status: 201, body: linked });
    expect(parts.conditions.link).toHaveBeenCalledWith(1, 4, 9, DOCUMENT_ID, "avery@example.com", ["handler", "adjuster", "manager"], { kind: "person", personId: 3 });
  });

  it.each([
    ["another organisation", "avery@example.com", "2", "4", "9", body, 404, "not_found"],
    ["an admin", "quinn@example.com", "1", "4", "9", body, 403, "not_permitted"],
    ["a claim id that is not one", "avery@example.com", "1", "x", "9", body, 404, "not_found"],
    ["a condition id that is not one", "avery@example.com", "1", "4", "0", body, 404, "not_found"],
    ["a body that is not a link", "avery@example.com", "1", "4", "9", { documentId: "made-up" }, 400, "bad_request"],
  ])("answers %s before the store", async (_name, email, organisationId, claimId, conditionId, sent, status, code) => {
    const { parts, order } = partsOf();
    expect(await answerLinking(email, organisationId, claimId, conditionId, sent, parts)).toMatchObject(error(status, code));
    expect(order).toEqual([]);
  });

  it("says why nothing was linked, in order: no condition, a decided claim, a closed condition, a document not of the claim, the most links", async () => {
    const full = Array.from({ length: 20 }, (_, index) => ({ ...LINKED, linkId: index + 1, documentId: `0b8f1c2e-3d4a-4b5c-8d6e-${String(index).padStart(12, "0")}` }));
    const cases: [Setup, number, string, string?][] = [
      [{ stored: undefined }, 404, "not_found"],
      [{ claim: undefined }, 404, "not_found"],
      [{ claim: DECIDED, stored: { ...CONDITION, status: "cleared" }, hasDocument: false }, 409, "already_decided"],
      [{ stored: { ...CONDITION, status: "cleared" }, hasDocument: false }, 409, "condition_changed"],
      [{ stored: { ...CONDITION, status: "waived" } }, 409, "condition_changed"],
      [{ stored: { ...CONDITION, documents: full }, hasDocument: false }, 422, "unknown_document", "documentId"],
      [{ stored: { ...CONDITION, documents: full } }, 422, "too_many_links"],
    ];
    for (const [setup, status, code, field] of cases) {
      const { parts, order } = partsOf(setup);
      expect(await answerLinking("avery@example.com", "1", "4", "9", body, parts)).toMatchObject(error(status, code, field));
      expect(order[0]).toBe("link");
    }
  });

  it("sends a document id in capitals to the store in lowercase, and finds it linked already", async () => {
    const stored = { ...CONDITION, status: "received", documents: [LINKED] };
    const { parts } = partsOf({ stored });
    const capitals = { documentId: DOCUMENT_ID.toUpperCase() };
    expect(await answerLinking("avery@example.com", "1", "4", "9", capitals, parts)).toEqual({ status: 200, body: stored });
    expect(parts.conditions.link).toHaveBeenCalledWith(1, 4, 9, DOCUMENT_ID, "avery@example.com", ["handler", "adjuster", "manager"], { kind: "person", personId: 3 });
    expect(parts.conditions.hasDocument).toHaveBeenCalledWith(1, 4, DOCUMENT_ID);
  });

  it("answers 200 with the condition when the document is linked already, after reading the membership again", async () => {
    const stored = { ...CONDITION, status: "received", documents: [LINKED] };
    const { changing, asked } = changingFind("avery@example.com", MEMBERS["avery@example.com"]);
    const { parts } = partsOf({ stored });
    expect(await answerLinking("avery@example.com", "1", "4", "9", body, { ...parts, find: changing })).toEqual({ status: 200, body: stored });
    expect(asked()).toBe(2);
  });

  it("never answers the condition to a person removed a moment ago, nor to one whose role lost the permission", async () => {
    for (const stored of [CONDITION, { ...CONDITION, documents: [LINKED] }]) {
      for (const [later, code] of [
        [undefined, "no_organisation"],
        [{ ...UMBRELLA, role: "admin", personId: 3 }, "not_permitted"],
      ] as const) {
        const { changing, asked } = changingFind("avery@example.com", later);
        const { parts } = partsOf({ stored });
        expect(await answerLinking("avery@example.com", "1", "4", "9", body, { ...parts, find: changing })).toMatchObject(error(403, code));
        expect(asked()).toBe(2);
      }
    }
  });
});

describe("answerUnlinking", () => {
  it("removes the link of that id with the organisation, the claim, the condition, the roles that manage and the person", async () => {
    const { parts } = partsOf({ written: CONDITION });
    expect(await answerUnlinking("morgan@example.com", "1", "4", "9", "5", parts)).toEqual({ status: 200, body: CONDITION });
    expect(parts.conditions.unlink).toHaveBeenCalledWith(1, 4, 9, 5, "morgan@example.com", ["handler", "adjuster", "manager"], { kind: "person", personId: 4 });
  });

  it.each([
    ["another organisation", "avery@example.com", "2", "5", 404, "not_found"],
    ["an admin", "quinn@example.com", "1", "5", 403, "not_permitted"],
    ["a link id that is not one", "avery@example.com", "1", "made-up", 404, "not_found"],
    ["a link id of zero", "avery@example.com", "1", "0", 404, "not_found"],
  ])("answers %s before the store", async (_name, email, organisationId, linkId, status, code) => {
    const { parts, order } = partsOf();
    expect(await answerUnlinking(email, organisationId, "4", "9", linkId, parts)).toMatchObject(error(status, code));
    expect(order).toEqual([]);
  });

  it("says why nothing was removed, in order: no condition, no such link on it, a decided claim, a closed condition", async () => {
    const cases: [Setup, number, string][] = [
      [{ stored: undefined, link: undefined }, 404, "not_found"],
      [{ link: undefined, claim: DECIDED }, 404, "not_found"],
      [{ claim: DECIDED, stored: { ...CONDITION, status: "cleared" } }, 409, "already_decided"],
      [{ stored: { ...CONDITION, status: "cleared" }, link: { removed: true } }, 409, "condition_changed"],
    ];
    for (const [setup, status, code] of cases) {
      const { parts, order } = partsOf(setup);
      expect(await answerUnlinking("avery@example.com", "1", "4", "9", "5", parts)).toMatchObject(error(status, code));
      expect(order[0]).toBe("unlink");
    }
  });

  it("answers 200 with the condition when the link was removed already, after reading the membership again", async () => {
    const { changing, asked } = changingFind("avery@example.com", MEMBERS["avery@example.com"]);
    const { parts } = partsOf({ link: { removed: true } });
    expect(await answerUnlinking("avery@example.com", "1", "4", "9", "5", { ...parts, find: changing })).toEqual({ status: 200, body: CONDITION });
    expect(asked()).toBe(2);
  });

  it("never answers the condition to a person removed a moment ago, and answers 403 when nothing was removed for no other reason", async () => {
    const { changing } = changingFind("avery@example.com", undefined);
    const removed = partsOf({ link: { removed: true } });
    expect(await answerUnlinking("avery@example.com", "1", "4", "9", "5", { ...removed.parts, find: changing })).toMatchObject(error(403, "no_organisation"));
    const live = partsOf();
    expect(await answerUnlinking("avery@example.com", "1", "4", "9", "5", live.parts)).toMatchObject(error(403, "no_organisation"));
  });
});
