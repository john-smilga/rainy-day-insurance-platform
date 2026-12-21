import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CAUSES,
  causeLabel,
  changedFacts,
  checkFiledIncident,
  deadlineText,
  DETAILS_CHANGED,
  DETAILS_DECIDED,
  DETAILS_UNCONFIRMED,
  detailsMessage,
  detailsResultAfterLoad,
  draftFrom,
  EDITING_NOT_AVAILABLE,
  editsDetails,
  followDetailsDraft,
  NOT_SET,
  saveDetails,
  todayInUtc,
} from "./claim-file";
import type { Claim } from "./claims";
import { RELOADING_CLAIM } from "./owner-section";

const CLAIM: Claim = {
  id: 7,
  policyNumber: "RD-00000007",
  product: "home",
  holderName: "Ada Rainwater",
  description: "Water came through the roof",
  status: "open",
  amountCents: 125_050,
  reportedOn: "2026-12-10",
  channel: "web",
  decidedOn: null,
  incidentOn: "2026-12-08",
  incidentPlace: "14 Puddle Lane, Drizzleton",
  cause: "storm",
  detailsVersion: 2,
  coverLimitCents: 25_000_000,
  deductibleCents: 100_000,
  assignBy: "2026-12-12",
  decideBy: "2026-12-31",
};

/** A claim filed before the incident details were recorded. */
const OLDER: Claim = { ...CLAIM, incidentOn: null, incidentPlace: null, cause: null, detailsVersion: 1 };

const TODAY = "2026-12-21";
const errorOf = (code: string, message: string, field?: string) => ({ error: { code, message, ...(field ? { field } : {}) } });

describe("the words of the claim file", () => {
  it("words each cause as the API's list, and one it does not know by its value", () => {
    expect(CAUSES.map(([value]) => value)).toEqual([
      "storm",
      "flood",
      "water_leak",
      "fire",
      "theft",
      "collision",
      "accidental_damage",
      "illness_or_injury",
      "travel_disruption",
      "lost_luggage",
      "other",
    ]);
    expect([causeLabel("storm"), causeLabel("lost_luggage"), causeLabel("other")]).toEqual(["Storm, wind or hail", "Lost or delayed luggage", "Something else"]);
    expect(causeLabel("hail_storm")).toBe("hail storm");
  });

  it("gives today in UTC", () => {
    expect(todayInUtc(new Date("2026-12-21T23:30:00-05:00"))).toBe("2026-12-22");
  });

  it("tells a deadline that is not set, done, overdue the day after, and due on the day itself", () => {
    expect([deadlineText(null, false, TODAY), deadlineText(undefined, true, TODAY)]).toEqual([NOT_SET, NOT_SET]);
    expect(deadlineText("2026-12-12", true, TODAY)).toBe("2026-12-12, done");
    expect(deadlineText("2026-12-20", false, TODAY)).toBe("2026-12-20, overdue");
    expect(deadlineText("2026-12-21", false, TODAY)).toBe("2026-12-21");
    expect(deadlineText("2026-12-31", false, TODAY)).toBe("2026-12-31");
  });

  it("offers an edit only to a role that may, on an undecided claim with a version", () => {
    expect(editsDetails(CLAIM, true)).toBe(true);
    expect(editsDetails(CLAIM, false)).toBe(false);
    expect(editsDetails({ ...CLAIM, status: "approved" }, true)).toBe(false);
    expect(editsDetails({ status: "open" }, true)).toBe(false);
  });
});

describe("checkFiledIncident", () => {
  const values = { incidentOn: "2026-12-20", incidentPlace: "  Rainport ferry terminal ", cause: "travel_disruption" };

  it("takes all three, the place trimmed", () => {
    expect(checkFiledIncident(values, TODAY)).toEqual({ ok: true, incident: { ...values, incidentPlace: "Rainport ferry terminal" } });
    expect(checkFiledIncident({ ...values, incidentOn: TODAY }, TODAY).ok).toBe(true);
  });

  it("requires all three", () => {
    expect(checkFiledIncident({ incidentOn: "", incidentPlace: "", cause: "" }, TODAY)).toEqual({
      ok: false,
      errors: { incidentOn: "Enter the day it happened.", incidentPlace: "Say where it happened.", cause: "Choose a cause." },
    });
  });

  it.each([
    [{ incidentOn: "2026-12-22" }, "incidentOn"],
    [{ incidentOn: "1999-12-31" }, "incidentOn"],
    [{ incidentOn: "2026-02-30" }, "incidentOn"],
    [{ incidentPlace: "   " }, "incidentPlace"],
    [{ incidentPlace: "☔".repeat(201) }, "incidentPlace"],
    [{ cause: "hail" }, "cause"],
  ])("refuses %j", (wrong, field) => {
    const checked = checkFiledIncident({ ...values, ...wrong }, TODAY);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(Object.keys(checked.errors)).toEqual([field]);
  });

  it("keeps a place of 200 code points", () => {
    expect(checkFiledIncident({ ...values, incidentPlace: "☔".repeat(200) }, TODAY).ok).toBe(true);
  });
});

describe("changedFacts", () => {
  const draft = (changes: Partial<{ incidentOn: string; incidentPlace: string; cause: string }> = {}) => ({ version: 2, incidentOn: "2026-12-08", incidentPlace: "14 Puddle Lane, Drizzleton", cause: "storm", ...changes });

  it("gives only the facts that differ", () => {
    expect(changedFacts(CLAIM, draft({ cause: "flood" }), TODAY)).toEqual({ kind: "changed", change: { cause: "flood" } });
    expect(changedFacts(CLAIM, draft({ incidentPlace: " 3 Cloud Row, Mistford ", incidentOn: "2026-12-07" }), TODAY)).toEqual({
      kind: "changed",
      change: { incidentOn: "2026-12-07", incidentPlace: "3 Cloud Row, Mistford" },
    });
  });

  it("lets an older claim record only its cause, the other two left empty", () => {
    expect(changedFacts(OLDER, { incidentOn: "", incidentPlace: "", cause: "water_leak" }, TODAY)).toEqual({ kind: "changed", change: { cause: "water_leak" } });
  });

  it("refuses to empty a recorded fact", () => {
    expect(changedFacts(CLAIM, draft({ incidentOn: "", incidentPlace: "  ", cause: "" }), TODAY)).toEqual({
      kind: "invalid",
      errors: {
        incidentOn: "A recorded date cannot be removed; correct it instead.",
        incidentPlace: "A recorded place cannot be removed; correct it instead.",
        cause: "A recorded cause cannot be removed; correct it instead.",
      },
    });
  });

  it("says nothing changed, also for a place that differs only in spaces", () => {
    expect(changedFacts(CLAIM, draft({ incidentPlace: " 14 Puddle Lane, Drizzleton " }), TODAY)).toEqual({ kind: "unchanged" });
    expect(changedFacts(OLDER, { incidentOn: "", incidentPlace: "", cause: "" }, TODAY)).toEqual({ kind: "unchanged" });
  });

  it("checks a changed day against the report day", () => {
    expect(changedFacts(CLAIM, draft({ incidentOn: "2026-12-11" }), TODAY)).toEqual({
      kind: "invalid",
      errors: { incidentOn: "Enter a day on or before the day the claim was reported, 2026-12-10." },
    });
    expect(changedFacts(CLAIM, draft({ cause: "hail" }), TODAY)).toMatchObject({ kind: "invalid", errors: { cause: expect.any(String) } });
  });
});

describe("saveDetails", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answering = (answer: () => Promise<Response>) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("sends a PATCH with the version and only the changed facts, and confirms the same claim with a version", async () => {
    const saved = { ...CLAIM, cause: "flood", detailsVersion: 3 };
    const fetch = answering(async () => Response.json(saved));
    expect(await saveDetails(2, 7, 2, { cause: "flood" })).toEqual({ kind: "saved", claim: saved });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect([url, init?.method, init?.body]).toEqual(["/api/v1/organisations/2/claims/7", "PATCH", JSON.stringify({ detailsVersion: 2, cause: "flood" })]);
  });

  it.each([
    ["another claim", async () => Response.json({ ...CLAIM, id: 8 }), { kind: "unconfirmed" }],
    ["a claim without a version", async () => Response.json({ ...CLAIM, detailsVersion: undefined }), { kind: "unconfirmed" }],
    ["someone changed the details first", async () => Response.json(errorOf("details_changed", "Made up."), { status: 409 }), { kind: "details-changed" }],
    ["someone decided first", async () => Response.json(errorOf("already_decided", "Made up."), { status: 409 }), { kind: "already-decided" }],
    ["an API without the edit", async () => Response.json(errorOf("not_found", "Not found."), { status: 404 }), { kind: "not-available" }],
    ["the session ended", async () => new Response(null, { status: 401 }), { kind: "signed-out" }],
    ["the API names the input", async () => Response.json(errorOf("bad_request", "Made-up message.", "incidentOn"), { status: 400 }), { kind: "invalid", errors: { incidentOn: "Made-up message." } }],
    ["the API names no input", async () => Response.json(errorOf("bad_request", "Made-up message."), { status: 400 }), { kind: "refused", message: "Made-up message." }],
    ["the role may not", async () => Response.json(errorOf("not_permitted", "Your role does not allow this."), { status: 403 }), { kind: "refused", message: "Your role does not allow this." }],
    ["the database is out", async () => Response.json(errorOf("unavailable", "Not now."), { status: 500 }), { kind: "unconfirmed" }],
    ["the connection drops", () => Promise.reject(new TypeError("made-up failure")), { kind: "unconfirmed" }],
  ])("tells when %s", async (_name, answer, result) => {
    answering(answer);
    expect(await saveDetails(2, 7, 2, { cause: "flood" })).toEqual(result);
  });
});

describe("the draft and the message of the details", () => {
  it("fills a draft from the claim, empty facts as empty text, and none without a version", () => {
    expect(draftFrom(CLAIM)).toEqual({ version: 2, incidentOn: "2026-12-08", incidentPlace: "14 Puddle Lane, Drizzleton", cause: "storm" });
    expect(draftFrom(OLDER)).toEqual({ version: 1, incidentOn: "", incidentPlace: "", cause: "" });
    expect(draftFrom({ ...CLAIM, detailsVersion: undefined })).toBeUndefined();
  });

  it("keeps a draft only while the claim is at its version", () => {
    const draft = { version: 2, incidentOn: "2026-12-08", incidentPlace: "Made-up place", cause: "flood" };
    expect(followDetailsDraft(draft, CLAIM)).toBe(draft);
    expect(followDetailsDraft(draft, { detailsVersion: 3 })).toBeUndefined();
    expect(followDetailsDraft(undefined, CLAIM)).toBeUndefined();
  });

  it("says the claim is loading after someone came first, and what happened only once the fresh claim arrived", () => {
    expect([detailsMessage({ kind: "details-changed" }, false), detailsMessage({ kind: "already-decided" }, false)]).toEqual([RELOADING_CLAIM, RELOADING_CLAIM]);
    expect(detailsMessage({ kind: "details-changed" }, true)).toBe(DETAILS_CHANGED);
    expect(detailsMessage({ kind: "already-decided" }, true)).toBe(DETAILS_DECIDED);
    expect(DETAILS_CHANGED).toBe("Someone changed the incident details first. They now show the newest values.");
  });

  it("names every other outcome", () => {
    expect(detailsMessage({ kind: "not-available" }, true)).toBe(EDITING_NOT_AVAILABLE);
    expect(detailsMessage({ kind: "signed-out" }, true)).toBe("Sign in again to change the details.");
    expect(detailsMessage({ kind: "unconfirmed" }, true)).toBe(DETAILS_UNCONFIRMED);
    expect(detailsMessage({ kind: "refused", message: "Made-up message." }, true)).toBe("Made-up message.");
    expect([detailsMessage({ kind: "saved", claim: CLAIM }, true), detailsMessage({ kind: "invalid", errors: {} }, true), detailsMessage(undefined, true)]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("keeps that someone came first through the load, and drops a passing failure after a load that started after the answer", () => {
    expect(detailsResultAfterLoad({ kind: "details-changed" }, 9, 4)).toEqual({ kind: "details-changed" });
    expect(detailsResultAfterLoad({ kind: "already-decided" }, 9, 4)).toEqual({ kind: "already-decided" });
    expect(detailsResultAfterLoad({ kind: "unconfirmed" }, 9, 4)).toBeUndefined();
    expect(detailsResultAfterLoad({ kind: "unconfirmed" }, 3, 4)).toEqual({ kind: "unconfirmed" });
  });
});
