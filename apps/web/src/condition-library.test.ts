import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addTemplate,
  changeTemplate,
  checkTemplate,
  type ConditionTemplate,
  dueOnFor,
  inputOf,
  isTemplate,
  isTemplateList,
  loadTemplates,
  templateChangeOf,
} from "./condition-library";

const ENTRY: ConditionTemplate = { id: 7, title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: true, dueInDays: 10, active: true, version: 1 };

const errorOf = (code: string, message: string, field?: string) => ({ error: { code, message, ...(field ? { field } : {}) } });

function answering(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("an entry from the API", () => {
  it("is read with every field, and no due days as null", () => {
    expect(isTemplate(ENTRY)).toBe(true);
    expect(isTemplate({ ...ENTRY, dueInDays: null, active: false })).toBe(true);
    expect(isTemplate({ ...ENTRY, dueInDays: 365 })).toBe(true);
  });

  it.each([{ id: 0 }, { id: "7" }, { version: 0 }, { title: null }, { reason: 1 }, { blocking: "yes" }, { active: undefined }, { dueInDays: 0 }, { dueInDays: 366 }, { dueInDays: 1.5 }, { dueInDays: "7" }])(
    "is refused with %j",
    (wrong) => {
      expect(isTemplate({ ...ENTRY, ...wrong })).toBe(false);
    },
  );

  it("comes in a list", () => {
    expect(isTemplateList({ data: [ENTRY] })).toBe(true);
    expect(isTemplateList({ data: [] })).toBe(true);
    expect(isTemplateList({ data: [{ ...ENTRY, id: "x" }] })).toBe(false);
    expect(isTemplateList([ENTRY])).toBe(false);
  });
});

describe("the checks before sending", () => {
  const input = { title: " Made-up survey report ", reason: "A made-up survey.", blocking: false, dueInDays: " 7 " };

  it("give the entry trimmed, with empty days as null", () => {
    expect(checkTemplate(input)).toEqual({ ok: true, template: { title: "Made-up survey report", reason: "A made-up survey.", blocking: false, dueInDays: 7 } });
    expect(checkTemplate({ ...input, dueInDays: "" })).toMatchObject({ ok: true, template: { dueInDays: null } });
    expect(checkTemplate({ ...input, dueInDays: "365" })).toMatchObject({ ok: true, template: { dueInDays: 365 } });
  });

  it("refuse each wrong field next to it, counting in code points", () => {
    expect(checkTemplate({ ...input, title: "  " })).toEqual({ ok: false, errors: { title: "Enter a title." } });
    expect(checkTemplate({ ...input, reason: "x".repeat(1_001) })).toMatchObject({ ok: false, errors: { reason: expect.stringMatching(/1,000/) } });
    expect(checkTemplate({ ...input, title: "\u{1F327}".repeat(120) }).ok).toBe(true);
    expect(checkTemplate({ ...input, title: "\u{1F327}".repeat(121) }).ok).toBe(false);
    for (const dueInDays of ["0", "366", "1.5", "-3", "seven", "1e2"]) {
      expect(checkTemplate({ ...input, dueInDays })).toMatchObject({ ok: false, errors: { dueInDays: "Enter a whole number of days from 1 to 365, or leave it empty." } });
    }
  });

  it("send only the fields that differ from the entry shown", () => {
    const checked = checkTemplate({ ...inputOf(ENTRY), reason: "Made up, in other words.", dueInDays: "" });
    expect(checked.ok && templateChangeOf(ENTRY, checked.template)).toEqual({ reason: "Made up, in other words.", dueInDays: null });
    const same = checkTemplate(inputOf(ENTRY));
    expect(same.ok && templateChangeOf(ENTRY, same.template)).toEqual({});
  });
});

describe("the due day from an entry", () => {
  it("is today in UTC plus the days, across a month and a year end, or empty without days", () => {
    expect(dueOnFor({ dueInDays: 7 }, "2026-12-28")).toBe("2027-01-04");
    expect(dueOnFor({ dueInDays: 7 }, "2026-02-25")).toBe("2026-03-04");
    expect(dueOnFor({ dueInDays: null }, "2026-12-21")).toBe("");
  });
});

describe("loadTemplates", () => {
  it("loads the library of the organisation", async () => {
    const fetch = answering(async () => Response.json({ data: [ENTRY] }));
    expect(await loadTemplates(2, new AbortController().signal)).toEqual({ kind: "loaded", templates: [ENTRY] });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/condition-templates");
  });

  it.each([
    [401, {}, { kind: "signed-out" }],
    [404, errorOf("not_found", "Not found."), { kind: "not-available" }],
    [500, errorOf("failed", "Made up."), { kind: "failed" }],
    [200, { data: [{ ...ENTRY, id: 0 }] }, { kind: "failed" }],
  ])("reads an answer of %i", async (status, body, list) => {
    answering(async () => Response.json(body, { status }));
    expect(await loadTemplates(2, new AbortController().signal)).toEqual(list);
  });

  it("fails when no answer comes", async () => {
    answering(() => Promise.reject(new Error("made-up network failure")));
    expect(await loadTemplates(2, new AbortController().signal)).toEqual({ kind: "failed" });
  });
});

describe("the writes", () => {
  const NEW = { title: "Made-up survey report", reason: "A made-up survey.", blocking: true, dueInDays: null };

  it("add with exactly the entry, confirmed by any entry", async () => {
    const fetch = answering(async () => Response.json({ ...ENTRY, dueInDays: null }, { status: 201 }));
    expect(await addTemplate(2, NEW)).toEqual({ kind: "changed", template: { ...ENTRY, dueInDays: null } });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/condition-templates", "POST", JSON.stringify(NEW)]);
    answering(async () => Response.json({ ok: true }, { status: 201 }));
    expect(await addTemplate(2, NEW)).toEqual({ kind: "unconfirmed" });
  });

  it("change with the version seen and only the changed fields, confirmed by that entry at a newer version", async () => {
    const changed = { ...ENTRY, active: false, version: 2 };
    const fetch = answering(async () => Response.json(changed));
    expect(await changeTemplate(2, ENTRY, { active: false })).toEqual({ kind: "changed", template: changed });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/condition-templates/7", "PATCH", '{"version":1,"active":false}']);
    for (const answer of [{ ...changed, id: 8 }, { ...changed, version: 1 }, { ok: true }]) {
      answering(async () => Response.json(answer));
      expect(await changeTemplate(2, ENTRY, { active: false })).toEqual({ kind: "unconfirmed" });
    }
  });

  it.each([
    [409, errorOf("template_changed", "Made up."), { kind: "template-changed" }],
    [422, errorOf("template_title_taken", "Your library already has a condition with this title.", "title"), { kind: "refused", message: "Your library already has a condition with this title.", field: "title" }],
    [422, errorOf("too_many_templates", "A library can hold up to 100 conditions."), { kind: "refused", message: "A library can hold up to 100 conditions." }],
    [403, errorOf("not_permitted", "Your role does not allow this."), { kind: "refused", message: "Your role does not allow this." }],
    [404, errorOf("not_found", "Not found."), { kind: "not-available" }],
    [401, errorOf("not_signed_in", "Sign in first."), { kind: "signed-out" }],
    [500, errorOf("failed", "Something went wrong."), { kind: "unconfirmed" }],
  ])("read an answer of %i", async (status, body, result) => {
    for (const send of [() => addTemplate(2, NEW), () => changeTemplate(2, ENTRY, { title: "Made up" })]) {
      answering(async () => Response.json(body, { status }));
      expect(await send()).toEqual(result);
    }
  });

  it("are unconfirmed when no answer comes", async () => {
    answering(() => Promise.reject(new Error("made-up network failure")));
    expect(await addTemplate(2, NEW)).toEqual({ kind: "unconfirmed" });
    expect(await changeTemplate(2, ENTRY, { active: false })).toEqual({ kind: "unconfirmed" });
  });
});
