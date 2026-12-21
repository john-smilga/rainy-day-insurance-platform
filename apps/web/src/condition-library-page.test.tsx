import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConditionTemplate } from "./condition-library";
import {
  ConditionLibraryPage,
  editChange,
  EMPTY_INPUT,
  LIBRARY_FAILED,
  LIBRARY_INTRO,
  LIBRARY_NOT_AVAILABLE_YET,
  LIBRARY_READ_ONLY,
  LibraryArea,
  type LibraryAreaProps,
  LIBRARY_NOT_RELOADED,
  LIBRARY_RELOADING,
  libraryFormAfterList,
  libraryMessage,
  saveOff,
  TEMPLATE_CHANGED,
  TEMPLATE_CHANGED_NOT_SHOWN,
  TEMPLATE_CHANGED_WHILE_EDITING,
  withTemplate,
} from "./condition-library-page";
import { inputOf } from "./condition-library";

const SURVEY: ConditionTemplate = { id: 7, title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: true, dueInDays: 10, active: true, version: 1 };
const OWNERSHIP: ConditionTemplate = { id: 8, title: "Proof of ownership", reason: "A made-up receipt.", blocking: false, dueInDays: null, active: false, version: 3 };

const loaded = (templates: ConditionTemplate[]) => ({ kind: "loaded" as const, templates });

const draw = (props: Partial<LibraryAreaProps> = {}) =>
  renderToStaticMarkup(
    <LibraryArea
      list={loaded([SURVEY, OWNERSHIP])}
      canManage
      form={undefined}
      stale={false}
      sending={undefined}
      busy={false}
      result={undefined}
      onForm={() => undefined}
      onSubmit={() => undefined}
      onToggle={() => undefined}
      {...props}
    />,
  );

const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((match) => match[2]?.replace(/<[^>]*>/g, ""));
const isDisabled = (html: string, words: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].some((match) => match[2]?.replace(/<[^>]*>/g, "") === words && / disabled=""/.test(match[1] ?? ""));

describe("the condition library page", () => {
  it("says what the library is, and asks to sign in before anything else", () => {
    const html = renderToStaticMarkup(<ConditionLibraryPage session={{ kind: "signed-out" }} />);
    expect(html).toContain("Condition library");
    expect(html).toContain(LIBRARY_INTRO);
    expect(html).toContain('href="/sign-in"');
  });

  it("shows each entry with its reason, its kind, its due days and whether it is active", () => {
    const html = draw();
    for (const text of ["Made-up survey report", "A made-up survey of the damage.", ">Blocking<", ">Not blocking<", "Due in 10 days", "No due date", ">Active<", ">Turned off<"]) {
      expect(html).toContain(text);
    }
    expect(draw({ list: loaded([{ ...SURVEY, dueInDays: 1 }]) })).toContain("Due in 1 day<");
  });

  it("gives a person who may change the library Edit and the switch of each entry, and the add", () => {
    expect(buttons(draw())).toEqual(["Edit", "Turn off", "Edit", "Turn on", "Add a condition to the library"]);
    expect(draw()).not.toContain(LIBRARY_READ_ONLY);
  });

  it("gives anyone else the table only, with its words", () => {
    const html = draw({ canManage: false, form: { kind: "add", input: EMPTY_INPUT, errors: {} } });
    expect(buttons(html)).toEqual([]);
    expect(html).toContain(LIBRARY_READ_ONLY);
    expect(html).toContain("Made-up survey report");
    expect(html).not.toContain('name="title"');
  });

  it("draws the add form with Blocking ticked, and each error next to its field", () => {
    const html = draw({ form: { kind: "add", input: EMPTY_INPUT, errors: { title: "Enter a title." } }, result: { kind: "refused", message: "Made-up days error.", field: "dueInDays" } });
    for (const name of ["title", "reason", "dueInDays"]) expect(html).toContain(`name="${name}"`);
    expect(html).toMatch(/aria-checked="true"|data-checked/);
    expect(html).toContain("Enter a title.");
    expect(html).toContain("Made-up days error.");
    expect(html).not.toContain('role="alert"');
    expect(buttons(html)).toEqual(["Edit", "Turn off", "Edit", "Turn on", "Add to the library", "Cancel"]);
  });

  it("shows a title taken next to the title, and a refusal without a field as a message", () => {
    const taken = draw({ form: { kind: "add", input: EMPTY_INPUT, errors: {} }, result: { kind: "refused", message: "Your library already has a condition with this title.", field: "title" } });
    expect(taken).toContain("Your library already has a condition with this title.");
    expect(taken).not.toContain('role="alert"');
    const full = draw({ form: { kind: "add", input: EMPTY_INPUT, errors: {} }, result: { kind: "refused", message: "A library can hold up to 100 conditions." } });
    expect(full).toMatch(/role="alert"[^>]*>A library can hold up to 100 conditions\./);
  });

  it("opens an edit filled with the entry, with Save off while nothing differs", () => {
    const same = draw({ form: { kind: "edit", id: 7, version: 1, input: inputOf(SURVEY), errors: {} } });
    expect(same).toContain('value="Made-up survey report"');
    expect(same).toContain('value="10"');
    expect(isDisabled(same, "Save")).toBe(true);
    const changed = draw({ form: { kind: "edit", id: 7, version: 1, input: { ...inputOf(SURVEY), dueInDays: "14" }, errors: {} } });
    expect(isDisabled(changed, "Save")).toBe(false);
    expect(buttons(changed)).toEqual(["Save", "Cancel", "Edit", "Turn on", "Add a condition to the library"]);
  });

  it("turns Save off only for input that checks and changes nothing, so input that does not check shows its errors", () => {
    expect(saveOff(SURVEY, inputOf(SURVEY))).toBe(true);
    expect(saveOff(SURVEY, { ...inputOf(SURVEY), dueInDays: "14" })).toBe(false);
    for (const input of [{ ...inputOf(SURVEY), dueInDays: "366" }, { ...inputOf(SURVEY), title: "" }, { ...inputOf(SURVEY), title: "   " }]) {
      expect(saveOff(SURVEY, input)).toBe(false);
      expect(isDisabled(draw({ form: { kind: "edit", id: 7, version: 1, input, errors: {} } }), "Save")).toBe(false);
    }
    // A click on Save checks the input, and the errors show next to their fields.
    const html = draw({ form: { kind: "edit", id: 7, version: 1, input: { ...inputOf(SURVEY), dueInDays: "366", title: "" }, errors: { title: "Enter a title.", dueInDays: "Enter a whole number of days from 1 to 365, or leave it empty." } } });
    expect(html).toContain("Enter a title.");
    expect(html).toContain("Enter a whole number of days from 1 to 365, or leave it empty.");
  });

  it("puts an entry a write gave back in its place, or adds it at the end", () => {
    const off = { ...SURVEY, active: false, version: 2 };
    expect(withTemplate([SURVEY, OWNERSHIP], off)).toEqual([off, OWNERSHIP]);
    const added = { ...SURVEY, id: 9, title: "Made-up drone survey" };
    expect(withTemplate([SURVEY], added)).toEqual([SURVEY, added]);
  });

  it("keeps a list that could not load again out of date, with Try again, and nothing in it can change", () => {
    const failed = draw({ freshness: "failed", onRetry: () => undefined });
    expect(failed).toContain("Made-up survey report");
    expect(failed).toContain(LIBRARY_NOT_RELOADED);
    expect(isDisabled(failed, "Try again")).toBe(false);
    for (const words of ["Edit", "Turn off", "Turn on", "Add a condition to the library"]) expect(isDisabled(failed, words)).toBe(true);
    const loading = draw({ freshness: "loading", onRetry: () => undefined });
    expect(loading).toContain(LIBRARY_RELOADING);
    expect(buttons(loading)).not.toContain("Try again");
    expect(isDisabled(loading, "Edit")).toBe(true);
    const fresh = draw({ onRetry: () => undefined });
    expect(buttons(fresh)).not.toContain("Try again");
    expect(isDisabled(fresh, "Edit")).toBe(false);
    // A first load that failed offers Try again too.
    expect(buttons(draw({ list: { kind: "failed" }, onRetry: () => undefined }))).toEqual(["Try again"]);
  });

  it("says the entry shows as it is now only once the library loaded again", () => {
    expect(libraryMessage({ kind: "template-changed" }, "fresh")).toBe(TEMPLATE_CHANGED);
    expect(libraryMessage({ kind: "template-changed" }, "loading")).toBe(TEMPLATE_CHANGED_NOT_SHOWN);
    expect(libraryMessage({ kind: "template-changed" }, "failed")).toBe(TEMPLATE_CHANGED_NOT_SHOWN);
    const failed = draw({ result: { kind: "template-changed" }, freshness: "failed", onRetry: () => undefined });
    expect(failed).not.toContain(TEMPLATE_CHANGED);
    expect(failed).toContain(TEMPLATE_CHANGED_NOT_SHOWN);
    expect(failed).toContain(LIBRARY_NOT_RELOADED);
  });

  it("sends only the changed fields of an edit, and nothing for one that does not check", () => {
    expect(editChange(SURVEY, { ...inputOf(SURVEY), dueInDays: "14", blocking: false })).toEqual({ blocking: false, dueInDays: 14 });
    expect(editChange(SURVEY, inputOf(SURVEY))).toEqual({});
    expect(editChange(SURVEY, { ...inputOf(SURVEY), title: "" })).toEqual({});
  });

  it("closes an edit when a load brings another version of its entry, or none, and keeps the add", () => {
    const edit = { kind: "edit" as const, id: 7, version: 1, input: inputOf(SURVEY), errors: {} };
    expect(libraryFormAfterList(edit, [SURVEY])).toEqual({ form: edit, stale: false });
    expect(libraryFormAfterList(edit, [{ ...SURVEY, version: 2 }])).toEqual({ form: undefined, stale: true });
    expect(libraryFormAfterList(edit, [OWNERSHIP])).toEqual({ form: undefined, stale: true });
    const add = { kind: "add" as const, input: EMPTY_INPUT, errors: {} };
    expect(libraryFormAfterList(add, [])).toEqual({ form: add, stale: false });
    expect(draw({ stale: true })).toContain(TEMPLATE_CHANGED_WHILE_EDITING);
    expect(TEMPLATE_CHANGED_WHILE_EDITING).toBe("This entry changed while you were editing. Check it, then try again.");
  });

  it("says someone changed the entry first, after the reload", () => {
    expect(libraryMessage({ kind: "template-changed" })).toBe(TEMPLATE_CHANGED);
    expect(TEMPLATE_CHANGED).toBe("Someone changed this entry first. It now shows as it is.");
    expect(draw({ result: { kind: "template-changed" } })).toContain(TEMPLATE_CHANGED);
    expect(libraryMessage({ kind: "changed", template: SURVEY })).toBeUndefined();
    expect(libraryMessage({ kind: "unconfirmed" })).toMatch(/could not confirm/);
  });

  it("says when the library is not there, failed to load, or still loads", () => {
    expect(draw({ list: { kind: "not-available" } })).toContain(LIBRARY_NOT_AVAILABLE_YET);
    expect(LIBRARY_NOT_AVAILABLE_YET).toBe("The condition library is not available yet.");
    expect(draw({ list: { kind: "failed" } })).toContain(LIBRARY_FAILED);
    expect(LIBRARY_FAILED).toBe("The library cannot be loaded right now.");
    expect(draw({ list: "loading" })).toContain("Loading…");
    expect(draw({ list: { kind: "signed-out" } })).toContain('href="/sign-in"');
  });

  it("turns every button off while a write is on its way", () => {
    const html = draw({ busy: true, sending: 7 });
    expect([...html.matchAll(/<button([^>]*)>/g)].every((match) => / disabled=""/.test(match[1] ?? ""))).toBe(true);
    expect(buttons(html)).toContain("Saving…");
  });
});
