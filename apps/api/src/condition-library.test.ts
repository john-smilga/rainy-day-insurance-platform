import { describe, expect, it, vi } from "vitest";
import {
  answerTemplateAdding,
  answerTemplateChange,
  answerTemplateList,
  type ConditionTemplate,
  DUE_IN_DAYS_LIMIT,
  readNewTemplate,
  readTemplateChange,
  TEMPLATE_LIMIT,
} from "./condition-library.js";
import type { TemplateStore, TemplateWrite } from "./condition-library-store.js";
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

const ENTRY: ConditionTemplate = {
  id: 7,
  title: "Made-up survey report",
  reason: "A made-up survey of the damage.",
  blocking: true,
  dueInDays: 10,
  active: true,
  version: 1,
};

type Setup = { written?: TemplateWrite; stored?: ConditionTemplate | undefined; count?: number; taken?: boolean };

/** A library whose write gives `written` and whose entry 7 is `stored`, noting the order of calls. */
function partsOf(setup: Setup = {}) {
  const { written, count = 3, taken = false } = setup;
  const stored = "stored" in setup ? setup.stored : ENTRY;
  const order: string[] = [];
  const noted =
    <T,>(name: string, value: T) =>
    async () => {
      order.push(name);
      return value;
    };
  const templates: TemplateStore = {
    list: vi.fn(noted("list", [ENTRY])),
    find: vi.fn(noted("find", stored)),
    add: vi.fn(noted("add", written)),
    change: vi.fn(noted("change", written)),
    count: vi.fn(noted("count", count)),
    titleTaken: vi.fn(noted("titleTaken", taken)),
  };
  return { parts: { find, templates }, templates, order };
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

const NEW = { title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: true, dueInDays: 10 };

describe("readNewTemplate", () => {
  it("takes a right body, trimmed, with no due date as null", () => {
    expect(readNewTemplate({ ...NEW, title: "  Made-up survey report  " })).toEqual({ ok: true, template: NEW });
    expect(readNewTemplate({ ...NEW, dueInDays: null })).toEqual({ ok: true, template: { ...NEW, dueInDays: null } });
    expect(readNewTemplate({ ...NEW, dueInDays: 1 }).ok).toBe(true);
    expect(readNewTemplate({ ...NEW, dueInDays: DUE_IN_DAYS_LIMIT }).ok).toBe(true);
  });

  it("refuses a key of another name, such as active, without a field", () => {
    for (const extra of [{ active: false }, { version: 1 }, { colour: "made-up" }]) {
      const read = readNewTemplate({ ...NEW, ...extra });
      expect(read).toMatchObject({ ok: false, answer: { status: 400 } });
      expect(read.ok ? undefined : read.answer.body.error.field).toBeUndefined();
    }
  });

  it.each([
    ["title", { ...NEW, title: undefined }],
    ["title", { ...NEW, title: "   " }],
    ["title", { ...NEW, title: "x".repeat(121) }],
    ["reason", { ...NEW, reason: undefined }],
    ["reason", { ...NEW, reason: "x".repeat(1_001) }],
    ["blocking", { ...NEW, blocking: undefined }],
    ["blocking", { ...NEW, blocking: "yes" }],
    ["dueInDays", { ...NEW, dueInDays: undefined }],
    ["dueInDays", { ...NEW, dueInDays: 0 }],
    ["dueInDays", { ...NEW, dueInDays: 366 }],
    ["dueInDays", { ...NEW, dueInDays: 1.5 }],
    ["dueInDays", { ...NEW, dueInDays: "7" }],
  ])("refuses a wrong %s with its own field", (field, sent) => {
    expect(readNewTemplate(sent)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field } } } });
  });

  it("counts in code points, so an emoji is one character, and refuses a null character with its message", () => {
    expect(readNewTemplate({ ...NEW, title: "\u{1F327}".repeat(120) }).ok).toBe(true);
    expect(readNewTemplate({ ...NEW, title: "\u{1F327}".repeat(121) }).ok).toBe(false);
    expect(readNewTemplate({ ...NEW, reason: "made\u0000up" })).toMatchObject({
      ok: false,
      answer: { body: { error: { field: "reason", message: "Remove the null character from this text." } } },
    });
  });
});

describe("readTemplateChange", () => {
  it("takes only what is sent, trimmed, with the version", () => {
    expect(readTemplateChange({ version: 2, title: " Made-up title ", active: false })).toEqual({ ok: true, version: 2, change: { title: "Made-up title", active: false } });
    expect(readTemplateChange({ version: 1, dueInDays: null })).toEqual({ ok: true, version: 1, change: { dueInDays: null } });
    expect(readTemplateChange({ version: 1, reason: "Made up", blocking: false })).toEqual({ ok: true, version: 1, change: { reason: "Made up", blocking: false } });
  });

  it("refuses a change with only the version, and a key of another name, without a field", () => {
    for (const sent of [{ version: 1 }, { version: 1, id: 9 }, { version: 1, title: "Made up", createdAt: "2026-01-01" }]) {
      const read = readTemplateChange(sent);
      expect(read).toMatchObject({ ok: false, answer: { status: 400 } });
      expect(read.ok ? undefined : read.answer.body.error.field).toBeUndefined();
    }
  });

  it.each([
    ["version", { title: "Made up" }],
    ["version", { version: 0, title: "Made up" }],
    ["version", { version: LARGEST_ID + 1, title: "Made up" }],
    ["title", { version: 1, title: "" }],
    ["reason", { version: 1, reason: "x".repeat(1_001) }],
    ["blocking", { version: 1, blocking: null }],
    ["dueInDays", { version: 1, dueInDays: 366 }],
    ["active", { version: 1, active: "no" }],
  ])("refuses a wrong %s with its own field", (field, sent) => {
    expect(readTemplateChange(sent)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field } } } });
  });
});

describe("answerTemplateList", () => {
  it.each(["avery@example.com", "morgan@example.com", "jordan@example.com", "quinn@example.com"])("gives %s the library of the organisation", async (email) => {
    const { parts, templates } = partsOf();
    expect(await answerTemplateList(email, "1", parts)).toEqual({ status: 200, body: { data: [ENTRY] } });
    expect(templates.list).toHaveBeenCalledWith(1);
  });

  it("answers another organisation and a person without one before the store", async () => {
    const { parts, order } = partsOf();
    expect(await answerTemplateList("avery@example.com", "2", parts)).toMatchObject(error(404, "not_found"));
    expect(await answerTemplateList("nobody@example.com", "1", parts)).toMatchObject(error(403, "no_organisation"));
    expect(order).toEqual([]);
  });
});

describe("answerTemplateAdding", () => {
  it.each(["jordan@example.com", "quinn@example.com"])("adds it for %s with the organisation, the roles that keep the library and the person", async (email) => {
    const { parts, templates } = partsOf({ written: ENTRY });
    expect(await answerTemplateAdding(email, "1", NEW, parts)).toEqual({ status: 201, body: ENTRY });
    expect(templates.add).toHaveBeenCalledWith(1, NEW, email, ["manager", "admin"], { kind: "person", personId: MEMBERS[email]?.personId });
  });

  it.each([
    ["another organisation", "jordan@example.com", "2", NEW, 404, "not_found"],
    ["a handler", "avery@example.com", "1", NEW, 403, "not_permitted"],
    ["an adjuster", "morgan@example.com", "1", NEW, 403, "not_permitted"],
    ["a wrong body", "jordan@example.com", "1", { ...NEW, title: "" }, 400, "bad_request"],
  ])("answers %s before the store", async (_name, email, organisationId, sent, status, code) => {
    const { parts, order } = partsOf();
    expect(await answerTemplateAdding(email, organisationId, sent, parts)).toMatchObject(error(status, code));
    expect(order).toEqual([]);
  });

  it("answers a title the unique index refused as taken, next to the title", async () => {
    const { parts, order } = partsOf({ written: { kind: "title-taken" } });
    expect(await answerTemplateAdding("jordan@example.com", "1", NEW, parts)).toMatchObject(error(422, "template_title_taken", "title"));
    expect(order).toEqual(["add"]);
  });

  it("says why nothing was added, in order: a full library, then a title taken", async () => {
    const full = partsOf({ count: TEMPLATE_LIMIT, taken: true });
    expect(await answerTemplateAdding("jordan@example.com", "1", NEW, full.parts)).toMatchObject(error(422, "too_many_templates"));
    const taken = partsOf({ count: TEMPLATE_LIMIT - 1, taken: true });
    expect(await answerTemplateAdding("jordan@example.com", "1", NEW, taken.parts)).toMatchObject(error(422, "template_title_taken", "title"));
    expect(taken.order).toEqual(["add", "count", "titleTaken"]);
    expect(taken.templates.titleTaken).toHaveBeenCalledWith(1, NEW.title, null);
  });

  it("answers a person removed or without the permission a moment ago from the membership read again", async () => {
    for (const [later, code] of [
      [undefined, "no_organisation"],
      [{ ...UMBRELLA, role: "handler", personId: 1 }, "not_permitted"],
    ] as const) {
      const { changing, asked } = changingFind("jordan@example.com", later);
      const { parts } = partsOf();
      expect(await answerTemplateAdding("jordan@example.com", "1", NEW, { ...parts, find: changing })).toMatchObject(error(403, code));
      expect(asked()).toBe(2);
    }
  });
});

describe("answerTemplateChange", () => {
  const body = { version: 1, reason: "A made-up survey, in more words." };

  it("changes it with the organisation, the entry, the version, the roles and the person", async () => {
    const changed = { ...ENTRY, reason: body.reason, version: 2 };
    const { parts, templates } = partsOf({ written: changed });
    expect(await answerTemplateChange("quinn@example.com", "1", "7", body, parts)).toEqual({ status: 200, body: changed });
    expect(templates.change).toHaveBeenCalledWith(1, 7, { reason: body.reason }, 1, "quinn@example.com", ["manager", "admin"], { kind: "person", personId: 5 });
  });

  it.each([
    ["another organisation", "jordan@example.com", "2", "7", body, 404, "not_found"],
    ["a handler", "avery@example.com", "1", "7", body, 403, "not_permitted"],
    ["an id that is not one", "jordan@example.com", "1", "x", body, 404, "not_found"],
    ["a change with only the version", "jordan@example.com", "1", "7", { version: 1 }, 400, "bad_request"],
  ])("answers %s before the store", async (_name, email, organisationId, templateId, sent, status, code) => {
    const { parts, order } = partsOf();
    expect(await answerTemplateChange(email, organisationId, templateId, sent, parts)).toMatchObject(error(status, code));
    expect(order).toEqual([]);
  });

  it("answers a new title the unique index refused as taken", async () => {
    const { parts } = partsOf({ written: { kind: "title-taken" } });
    expect(await answerTemplateChange("jordan@example.com", "1", "7", { version: 1, title: "Police report" }, parts)).toMatchObject(error(422, "template_title_taken", "title"));
  });

  it("says why nothing changed, in order: no such entry, another version, a title taken", async () => {
    const cases: [Setup, object, number, string][] = [
      [{ stored: undefined, taken: true }, { version: 9, title: "Police report" }, 404, "not_found"],
      [{ stored: { ...ENTRY, version: 2 }, taken: true }, { version: 1, title: "Police report" }, 409, "template_changed"],
      [{ taken: true }, { version: 1, title: "Police report" }, 422, "template_title_taken"],
    ];
    for (const [setup, sent, status, code] of cases) {
      const { parts } = partsOf(setup);
      expect(await answerTemplateChange("jordan@example.com", "1", "7", sent, parts)).toMatchObject(error(status, code));
    }
    const { parts, templates } = partsOf({ taken: true });
    await answerTemplateChange("jordan@example.com", "1", "7", { version: 1, title: "Police report" }, parts);
    expect(templates.titleTaken).toHaveBeenCalledWith(1, "Police report", 7);
  });

  it("gives the entry as it is when nothing differs, after reading the membership again", async () => {
    const { parts, order } = partsOf();
    expect(await answerTemplateChange("jordan@example.com", "1", "7", { version: 1, reason: ENTRY.reason, active: true }, parts)).toEqual({ status: 200, body: ENTRY });
    expect(order).toEqual(["change", "find"]);
    const { changing } = changingFind("jordan@example.com", undefined);
    expect(await answerTemplateChange("jordan@example.com", "1", "7", { version: 1, active: true }, { ...parts, find: changing })).toMatchObject(error(403, "no_organisation"));
  });

  it("answers someone came first when the entry still differs at the same version", async () => {
    const { parts } = partsOf();
    expect(await answerTemplateChange("jordan@example.com", "1", "7", { version: 1, active: false }, parts)).toMatchObject(error(409, "template_changed"));
  });
});
