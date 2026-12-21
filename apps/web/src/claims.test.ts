import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendPage,
  type ClaimPage,
  createClaimPager,
  type Filing,
  createFilingSender,
  type ListQuery,
  type ListState,
  type Outcome,
  UNCONFIRMED_MESSAGE,
  type Claim,
  claimsAddress,
  decideClaim,
  OLDER_API_DECISION,
  fileClaim,
  isClaim,
  isUndecided,
  finishMore,
  firstPage,
  formErrorsFrom,
  type ListView,
  loadClaim,
  loadClaims,
  readApiError,
  isClaimPage,
  ownerFromSearch,
  stageFromSearch,
  statusFromSearch,
} from "./claims";

const claimOf = (id: number): Claim => ({
  id,
  policyNumber: `RD-${String(id).padStart(8, "0")}`,
  product: "auto",
  holderName: "Hugo Galebrook",
  description: "Hail dented the bonnet",
  status: "open",
  amountCents: 45_000,
  reportedOn: "2026-07-01",
  channel: "web",
  decidedOn: null,
});

const errorOf = (code: string, message: string, field?: string) => ({ error: { code, message, ...(field ? { field } : {}) } });

describe("the status filter in the address", () => {
  it.each([
    ["", undefined],
    ["?status=open", "open"],
    ["?status=in+review", "in review"],
    ["?status=in%20review", "in review"],
    ["?status=closed", undefined],
    ["?other=1&status=rejected", "rejected"],
  ])("reads %j", (search, status) => {
    expect(statusFromSearch(search)).toBe(status);
  });

  it("writes an address that reads back the same", () => {
    expect(claimsAddress(undefined)).toBe("/claims");
    for (const status of ["open", "in review", "approved", "rejected"] as const) {
      const address = claimsAddress(status);
      expect(statusFromSearch(address.slice(address.indexOf("?")))).toBe(status);
    }
  });
});

describe("the form's errors", () => {
  it.each(["policyNumber", "description", "amountCents"])("puts the API's message next to %s", (field) => {
    expect(formErrorsFrom({ code: "bad_request", message: "Made-up message.", field })).toEqual({ [field]: "Made-up message." });
  });

  it("puts a message about no input, or another one, on the whole form", () => {
    expect(formErrorsFrom({ code: "bad_request", message: "Made-up message." })).toEqual({ form: "Made-up message." });
    expect(formErrorsFrom({ code: "bad_request", message: "Made-up message.", field: "made-up" })).toEqual({ form: "Made-up message." });
    expect(formErrorsFrom(undefined).form).toMatch(/could not be filed/);
  });

  it("reads only an error of the API's shape", () => {
    expect(readApiError(errorOf("unknown_policy", "Made up.", "policyNumber"))).toEqual({ code: "unknown_policy", message: "Made up.", field: "policyNumber" });
    for (const body of [undefined, null, { status: "error" }, { error: "made up" }, { error: { code: 1, message: "Made up." } }]) {
      expect(readApiError(body)).toBeUndefined();
    }
  });
});

describe("load more", () => {
  const shown: ListView = { kind: "shown", claims: [claimOf(3), claimOf(2)], nextCursor: "made-up-cursor", more: "loading" };

  it("adds the next page below, and takes its cursor", () => {
    expect(appendPage(shown, { kind: "loaded", value: { data: [claimOf(1)], nextCursor: null } })).toEqual({
      kind: "shown",
      claims: [claimOf(3), claimOf(2), claimOf(1)],
      nextCursor: null,
      more: "idle",
    });
  });

  it("keeps what is shown when the next page fails, so it can be asked again", () => {
    expect(appendPage(shown, { kind: "failed" })).toEqual({ ...shown, more: "failed" });
  });

  it("shows the sign-in when the session ended meanwhile", () => {
    expect(appendPage(shown, { kind: "signed-out" })).toEqual({ kind: "signed-out" });
  });

  it("starts with the first page", () => {
    expect(firstPage({ kind: "loaded", value: { data: [claimOf(1)], nextCursor: "c" } })).toEqual({ kind: "shown", claims: [claimOf(1)], nextCursor: "c", more: "idle" });
    expect(firstPage({ kind: "not-found" })).toEqual({ kind: "not-available" });
  });
});

describe("asking the API", () => {
  afterEach(() => vi.unstubAllGlobals());

  const answering = (response: Response) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => response);
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("asks for a page with its filter and cursor", async () => {
    const fetch = answering(Response.json({ data: [claimOf(1)], nextCursor: null }));
    const outcome = await loadClaims(2, { status: "in review", cursor: "made-up" }, new AbortController().signal);
    expect(outcome).toEqual({ kind: "loaded", value: { data: [claimOf(1)], nextCursor: null } });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims?status=in+review&cursor=made-up");
  });

  it.each([
    ["an older API without claims", new Response("Not found", { status: 404 }), "not-available"],
    ["a claim this API does not know", Response.json(errorOf("not_found", "Not found."), { status: 404 }), "not-found"],
    ["a sign-in that ended", Response.json(errorOf("not_signed_in", "Sign in first."), { status: 401 }), "signed-out"],
    ["a database that is out", Response.json(errorOf("unavailable", "Not now."), { status: 503 }), "failed"],
    ["an answer of another shape", Response.json({ id: "made up" }), "failed"],
  ])("tells %s", async (_name, response, kind) => {
    answering(response);
    expect((await loadClaim(2, 7, new AbortController().signal)).kind).toBe(kind);
  });

  it("files a claim and gives it back", async () => {
    const fetch = answering(Response.json(claimOf(501), { status: 201 }));
    const input = { policyNumber: "RD-00000001", description: "Made up", amountCents: 100 };
    expect(await fileClaim(2, input)).toEqual({ kind: "filed", claim: claimOf(501) });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/claims", "POST", JSON.stringify(input)]);
  });

  it.each([
    ["the API names the input", Response.json(errorOf("bad_request", "Made-up message.", "description"), { status: 400 }), { kind: "invalid", errors: { description: "Made-up message." } }],
    ["the policy is not the organisation's", Response.json(errorOf("unknown_policy", "Made-up message.", "policyNumber"), { status: 422 }), { kind: "invalid", errors: { policyNumber: "Made-up message." } }],
    ["the API has no claims yet", new Response("Not found", { status: 404 }), { kind: "not-available" }],
    ["the session ended", new Response(null, { status: 401 }), { kind: "signed-out" }],
    ["the database is out", Response.json(errorOf("unavailable", "Not now."), { status: 503 }), { kind: "unconfirmed" }],
  ])("tells when %s", async (_name, response, filing) => {
    answering(response);
    expect(await fileClaim(2, { policyNumber: "RD-00000001", description: "Made up", amountCents: 100 })).toEqual(filing);
  });
});

describe("filing that cannot be confirmed", () => {
  afterEach(() => vi.unstubAllGlobals());
  const input = { policyNumber: "RD-00000001", description: "Made up", amountCents: 100 };

  it.each([
    ["the connection drops", () => Promise.reject(new TypeError("made-up failure"))],
    ["the time runs out", () => Promise.reject(new DOMException("made up", "TimeoutError"))],
    ["a gateway gives up waiting", async () => new Response("<html>made up</html>", { status: 504 })],
    ["a gateway gets no answer", async () => new Response("<html>made up</html>", { status: 502 })],
    ["the API stores it, but its answer cannot be read", async () => new Response("made up", { status: 201 })],
  ])("is unconfirmed when %s", async (_name, answer) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    expect(await fileClaim(2, input)).toEqual({ kind: "unconfirmed" });
  });

  it.each([500, 503])("is unconfirmed for a server error %i, even in the API's own shape", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "unavailable", message: "Not now." } }, { status })));
    expect(await fileClaim(2, input)).toEqual({ kind: "unconfirmed" });
  });

  it.each([
    [400, "bad_request"],
    [403, "csrf_failed"],
    [404, "not_found"],
    [422, "unknown_policy"],
  ])("is a clear refusal for %i", async (status, code) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code, message: "Made-up message." } }, { status })));
    expect(await fileClaim(2, input)).toEqual({ kind: "invalid", errors: { form: "Made-up message." } });
  });

  it("says to check the claims before filing again", () => {
    expect(UNCONFIRMED_MESSAGE).toBe("We could not confirm the claim was filed. Check your claims before filing again.");
  });
});

describe("the pager of the list", () => {
  /** A pager whose questions wait until the test answers them, by the filter and cursor they were asked with. */
  function pager() {
    const asked: { query: ListQuery; signal: AbortSignal; answer: (outcome: Outcome<ClaimPage>) => void }[] = [];
    const states: ListState[] = [];
    const load = (query: ListQuery, signal: AbortSignal) =>
      new Promise<Outcome<ClaimPage>>((resolve) => {
        asked.push({ query, signal, answer: resolve });
      });
    const paging = createClaimPager(load, (state) => states.push(state));
    const last = () => states.at(-1);
    return { paging, asked, last };
  }
  const page = (ids: number[], nextCursor: string | null): Outcome<ClaimPage> => ({ kind: "loaded", value: { data: ids.map(claimOf), nextCursor } });
  const ids = (state: ListState | undefined) => (state?.view.kind === "shown" ? state.view.claims.map((claim) => claim.id) : []);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("adds the next page to the list that asked for it", async () => {
    const { paging, asked, last } = pager();
    paging.start("2 open", { status: "open", owner: undefined });
    asked[0]?.answer(page([9, 8], "cursor-a"));
    await settle();
    paging.more();
    expect(asked[1]?.query).toEqual({ status: "open", cursor: "cursor-a" });
    asked[1]?.answer(page([7], null));
    await settle();
    expect(ids(last())).toEqual([9, 8, 7]);
  });

  it("cancels a next page when the filter changes, and never adds it to the new list", async () => {
    const { paging, asked, last } = pager();
    paging.start("2 open", { status: "open", owner: undefined });
    asked[0]?.answer(page([9, 8], "cursor-a"));
    await settle();
    paging.more();
    paging.start("2 approved", { status: "approved", owner: undefined });
    expect(asked[1]?.signal.aborted).toBe(true);
    asked[2]?.answer(page([5], "cursor-b"));
    await settle();
    asked[1]?.answer(page([7], null));
    await settle();
    expect(last()).toMatchObject({ key: "2 approved", view: { kind: "shown", nextCursor: "cursor-b" } });
    expect(ids(last())).toEqual([5]);
  });

  it("ignores a late first page of the filter before", async () => {
    const { paging, asked, last } = pager();
    paging.start("2 open", { status: "open", owner: undefined });
    paging.start("2 approved", { status: "approved", owner: undefined });
    asked[1]?.answer(page([5], null));
    asked[0]?.answer(page([9], null));
    await settle();
    expect(ids(last())).toEqual([5]);
  });

  it("asks for one next page at a time", async () => {
    const { paging, asked } = pager();
    paging.start("2 ", { status: undefined, owner: undefined });
    asked[0]?.answer(page([9], "cursor-a"));
    await settle();
    paging.more();
    paging.more();
    expect(asked).toHaveLength(2);
  });
});

describe("the pager under an owner filter", () => {
  it("sends both filters with every page, and shows the claims only when the API applied the owner filter", async () => {
    const asked: { query: ListQuery; answer: (outcome: Outcome<ClaimPage>) => void }[] = [];
    const states: ListState[] = [];
    const paging = createClaimPager(
      (query) => new Promise<Outcome<ClaimPage>>((resolve) => asked.push({ query, answer: resolve })),
      (state) => states.push(state),
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    paging.start("2 open mine", { status: "open", owner: "mine" });
    expect(asked[0]?.query).toEqual({ status: "open", owner: "mine" });
    asked[0]?.answer({ kind: "loaded", value: { data: [claimOf(9)], nextCursor: "cursor-a", owner: "mine" } });
    await settle();
    paging.more();
    expect(asked[1]?.query).toEqual({ status: "open", owner: "mine", cursor: "cursor-a" });
    asked[1]?.answer({ kind: "loaded", value: { data: [claimOf(8)], nextCursor: null, owner: "mine" } });
    await settle();
    expect(states.at(-1)?.view).toMatchObject({ kind: "shown", claims: [claimOf(9), claimOf(8)] });
    paging.start("2  unassigned", { status: undefined, owner: "unassigned" });
    asked[2]?.answer({ kind: "loaded", value: { data: [claimOf(7)], nextCursor: null } });
    await settle();
    expect(states.at(-1)?.view).toEqual({ kind: "owner-filter-not-available" });
  });
});

describe("the owner filter", () => {
  it.each([
    ["", undefined],
    ["?owner=mine", "mine"],
    ["?owner=unassigned", "unassigned"],
    ["?owner=Mine", undefined],
    ["?owner=someone", undefined],
  ])("reads %j", (search, owner) => {
    expect(ownerFromSearch(search)).toBe(owner);
  });

  it("keeps both filters in the address, and reads them back", () => {
    expect(claimsAddress(undefined, undefined)).toBe("/claims");
    expect(claimsAddress(undefined, "mine")).toBe("/claims?owner=mine");
    const address = claimsAddress("in review", "unassigned");
    const search = address.slice(address.indexOf("?"));
    expect([statusFromSearch(search), ownerFromSearch(search)]).toEqual(["in review", "unassigned"]);
  });

  it("reads a page with or without the filter it applied, but not one it does not know", () => {
    for (const owner of [undefined, null, "mine", "unassigned"]) {
      expect(isClaimPage({ data: [claimOf(1)], nextCursor: null, ...(owner === undefined ? {} : { owner }) })).toBe(true);
    }
    expect(isClaimPage({ data: [], nextCursor: null, owner: "someone" })).toBe(false);
  });

  it("shows no claims when the API did not apply the owner filter asked for, as an older API that lists every claim", () => {
    const older: Outcome<ClaimPage> = { kind: "loaded", value: { data: [claimOf(1)], nextCursor: null } };
    const other: Outcome<ClaimPage> = { kind: "loaded", value: { data: [claimOf(1)], nextCursor: null, owner: "unassigned" } };
    const mine = { status: undefined, owner: "mine" } as const;
    const unassigned = { status: undefined, owner: "unassigned" } as const;
    expect(firstPage(older, mine)).toEqual({ kind: "owner-filter-not-available" });
    expect(firstPage(other, mine)).toEqual({ kind: "owner-filter-not-available" });
    expect(firstPage({ kind: "loaded", value: { data: [claimOf(1)], nextCursor: null, owner: "mine" } }, mine)).toMatchObject({ kind: "shown" });
    expect(firstPage(older)).toMatchObject({ kind: "shown" });
    const shown: ListView = { kind: "shown", claims: [claimOf(2)], nextCursor: "c", more: "loading" };
    expect(appendPage(shown, older, unassigned)).toEqual({ kind: "owner-filter-not-available" });
    expect(appendPage(shown, other, unassigned)).toMatchObject({ kind: "shown", claims: [claimOf(2), claimOf(1)] });
  });

  it("tells an API that does not know owners apart from a role that may not own, when the address asks for mine", async () => {
    const asked: { query: ListQuery; answer: (outcome: Outcome<ClaimPage>) => void }[] = [];
    const states: ListState[] = [];
    const paging = createClaimPager(
      (query) => new Promise<Outcome<ClaimPage>>((resolve) => asked.push({ query, answer: resolve })),
      (state) => states.push(state),
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    paging.start("2  mine", { status: undefined, owner: undefined, asked: "mine" });
    expect(asked[0]?.query).toEqual({ status: undefined, owner: undefined });
    asked[0]?.answer({ kind: "loaded", value: { data: [claimOf(1)], nextCursor: null } });
    await settle();
    expect(states.at(-1)?.view).toEqual({ kind: "owner-filter-not-available" });
    paging.start("3  mine", { status: undefined, owner: undefined, asked: "mine" });
    asked[1]?.answer({ kind: "loaded", value: { data: [claimOf(1)], nextCursor: "c", owner: null } });
    await settle();
    expect(states.at(-1)?.view).toMatchObject({ kind: "shown", claims: [claimOf(1)] });
    paging.more();
    expect(asked[2]?.query).toEqual({ status: undefined, owner: undefined, cursor: "c" });
    asked[2]?.answer({ kind: "loaded", value: { data: [claimOf(2)], nextCursor: null } });
    await settle();
    expect(states.at(-1)?.view).toEqual({ kind: "owner-filter-not-available" });
  });

  it("sends the owner filter to the API", async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ data: [], nextCursor: null, owner: "mine" }));
    vi.stubGlobal("fetch", fetch);
    await loadClaims(2, { status: "open", owner: "mine" }, new AbortController().signal);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims?status=open&owner=mine");
    vi.unstubAllGlobals();
  });
});

describe("finishMore", () => {
  const shownState = (generation: number, nextCursor: string | null): ListState => ({
    key: "2 open",
    generation,
    view: { kind: "shown", claims: [claimOf(9)], nextCursor, more: "loading" },
  });
  const next: Outcome<ClaimPage> = { kind: "loaded", value: { data: [claimOf(8)], nextCursor: null } };

  it("adds a page only for the same list, question and cursor", () => {
    const request = { key: "2 open", generation: 1, cursor: "cursor-a" };
    expect(finishMore(shownState(1, "cursor-a"), request, next).view).toMatchObject({ claims: [claimOf(9), claimOf(8)] });
    for (const state of [shownState(2, "cursor-a"), shownState(1, "cursor-b"), { ...shownState(1, "cursor-a"), key: "2 approved" }]) {
      expect(finishMore(state, request, next)).toBe(state);
    }
  });
});

describe("the sender of a form's filings", () => {
  const input = { policyNumber: "RD-00000001", description: "Made up", amountCents: 100 };

  it("hands on a result while the form is there", async () => {
    const handle = vi.fn();
    const sender = createFilingSender(async () => ({ kind: "filed", claim: claimOf(501) }), handle);
    sender.start();
    sender.send(input);
    await vi.waitFor(() => expect(handle).toHaveBeenCalledWith({ kind: "filed", claim: claimOf(501) }));
  });

  it("drops a result, redirect included, that arrives after the form went away", async () => {
    let answer: (filing: Filing) => void = () => undefined;
    const handle = vi.fn();
    const sender = createFilingSender(() => new Promise<Filing>((resolve) => (answer = resolve)), handle);
    sender.start();
    sender.send(input);
    sender.stop();
    answer({ kind: "filed", claim: claimOf(501) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handle).not.toHaveBeenCalled();
  });
});

describe("a decision on a claim", () => {
  afterEach(() => vi.unstubAllGlobals());

  const answering = (answer: () => Promise<Response>) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("approves with a note and gives back the claim", async () => {
    const decided = { ...claimOf(7), status: "approved", decidedOn: "2026-08-02", decidedBy: "Riley Made-up", decisionNote: "Checks out." };
    const fetch = answering(async () => Response.json(decided));
    expect(await decideClaim(2, 7, "approve", "Checks out.")).toEqual({ kind: "decided", claim: decided });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/claims/7/approve", "POST", '{"note":"Checks out."}']);
  });

  it.each([
    ["another claim", { ...claimOf(8), status: "approved" }],
    ["another status than the one asked for", { ...claimOf(7), status: "rejected" }],
    ["a claim still open", claimOf(7)],
  ])("is unconfirmed when a 200 answer holds %s", async (_name, answer) => {
    answering(async () => Response.json(answer));
    expect(await decideClaim(2, 7, "approve", "")).toEqual({ kind: "unconfirmed" });
  });

  it("rejects without a note when only spaces were typed", async () => {
    const fetch = answering(async () => Response.json({ ...claimOf(7), status: "rejected" }));
    await decideClaim(2, 7, "reject", "   ");
    expect([fetch.mock.calls[0]?.[0], fetch.mock.calls[0]?.[1]?.body]).toEqual(["/api/v1/organisations/2/claims/7/reject", "{}"]);
  });

  it.each([
    ["someone decided first", async () => Response.json(errorOf("already_decided", "Someone already decided this claim."), { status: 409 }), { kind: "already-decided" }],
    ["an older API without decisions", async () => Response.json(errorOf("not_found", "Not found."), { status: 404 }), { kind: "not-available" }],
    ["a page that is no API", async () => new Response("Not found", { status: 404 }), { kind: "not-available" }],
    ["the session ended", async () => new Response(null, { status: 401 }), { kind: "signed-out" }],
    ["a note that is too long", async () => Response.json(errorOf("bad_request", "Keep the note short.", "note"), { status: 400 }), { kind: "refused", message: "Keep the note short." }],
    ["a missing token", async () => Response.json(errorOf("csrf_failed", "No token."), { status: 403 }), { kind: "refused", message: "No token." }],
    [
      "the role may not decide",
      async () => Response.json(errorOf("not_permitted", "Your role does not allow this."), { status: 403 }),
      { kind: "not-permitted", message: "Your role does not allow this." },
    ],
    [
      "the person filed the claim",
      async () => Response.json(errorOf("own_claim", "You filed this claim, so someone else must decide it."), { status: 403 }),
      { kind: "not-permitted", message: "You filed this claim, so someone else must decide it." },
    ],
    [
      "a blocking condition is open",
      async () => Response.json(errorOf("conditions_open", "Clear or waive every blocking condition before approving this claim."), { status: 403 }),
      { kind: "conditions-open", message: "Clear or waive every blocking condition before approving this claim." },
    ],
    ["a body that is not JSON", async () => Response.json(errorOf("unsupported_body", "Send the body as JSON."), { status: 415 }), { kind: "refused", message: "Send the body as JSON." }],
    ["the database is out", async () => Response.json(errorOf("unavailable", "Not now."), { status: 503 }), { kind: "unconfirmed" }],
    ["a gateway gives up waiting", async () => new Response("<html>made up</html>", { status: 504 }), { kind: "unconfirmed" }],
    ["the answer cannot be read", async () => new Response("made up", { status: 200 }), { kind: "unconfirmed" }],
    ["the connection drops", () => Promise.reject(new TypeError("made-up failure")), { kind: "unconfirmed" }],
  ])("tells when %s", async (_name, answer, result) => {
    answering(answer);
    expect(await decideClaim(2, 7, "approve", "")).toEqual(result);
  });

  it("is offered only on an open claim or one in review", () => {
    expect(["open", "in review", "approved", "rejected"].map((status) => isUndecided({ status }))).toEqual([true, true, false, false]);
  });
});

describe("the open blocking conditions of a claim", () => {
  it("may be a whole number from 0, or missing from an older API", () => {
    expect(isClaim({ ...claimOf(7), openBlockingConditions: 0 })).toBe(true);
    expect(isClaim({ ...claimOf(7), openBlockingConditions: 3 })).toBe(true);
    expect(isClaim(claimOf(7))).toBe(true);
  });

  it.each([-1, 1.5, "2", null])("are refused as %j", (openBlockingConditions) => {
    expect(isClaim({ ...claimOf(7), openBlockingConditions })).toBe(false);
  });
});

describe("a claim from the API", () => {
  it("may come from an older API without the decision fields, but not with fields of another type", () => {
    expect(isClaim(claimOf(7))).toBe(true);
    expect(isClaim({ ...claimOf(7), decidedBy: null, decisionNote: null })).toBe(true);
    expect(isClaim({ ...claimOf(7), decidedBy: "Riley Made-up", decisionNote: "Checks out." })).toBe(true);
    expect(isClaim({ ...claimOf(7), decidedBy: 4 })).toBe(false);
    expect(isClaim({ ...claimOf(7), decisionNote: {} })).toBe(false);
  });

  it("may carry the filer's id, null or missing, but never as text", () => {
    expect(isClaim({ ...claimOf(7), filedById: 6 })).toBe(true);
    expect(isClaim({ ...claimOf(7), filedById: null })).toBe(true);
    expect(isClaim(claimOf(7))).toBe(true);
    expect(isClaim({ ...claimOf(7), filedById: "6" })).toBe(false);
    expect(isClaim({ ...claimOf(7), filedById: 1.5 })).toBe(false);
  });

  it("may name who filed it, or nobody, or come from an older API without the filer, but never as a number", () => {
    expect("filedBy" in claimOf(7)).toBe(false);
    expect(isClaim(claimOf(7))).toBe(true);
    expect(isClaim({ ...claimOf(7), filedBy: null })).toBe(true);
    expect(isClaim({ ...claimOf(7), filedBy: "Avery Made-up" })).toBe(true);
    expect(isClaim({ ...claimOf(7), filedBy: 3 })).toBe(false);
  });
});

describe("a claim with an owner", () => {
  it("may carry the owner and the latest change, null or missing, but never of another type", () => {
    const owned = { ...claimOf(7), owner: "Avery Made-up", ownerId: 3, assignedBy: "Jordan Made-up", assignedOn: "2026-12-20" };
    expect(isClaim(owned)).toBe(true);
    expect(isClaim({ ...claimOf(7), owner: null, ownerId: null, assignedBy: null, assignedOn: null })).toBe(true);
    expect(isClaim(claimOf(7))).toBe(true);
    for (const wrong of [{ owner: 3 }, { ownerId: "3" }, { ownerId: 1.5 }, { assignedBy: 1 }, { assignedOn: {} }]) expect(isClaim({ ...owned, ...wrong })).toBe(false);
  });
});

describe("a claim with its incident details", () => {
  const full = {
    ...claimOf(7),
    incidentOn: "2026-06-30",
    incidentPlace: "Car park on Gale Street, Mistford",
    cause: "storm",
    detailsVersion: 2,
    coverLimitCents: 5_000_000,
    deductibleCents: 50_000,
    assignBy: "2026-07-02",
    decideBy: "2026-07-31",
  };

  it("may carry the new fields, null, or come from an older API without them", () => {
    expect(isClaim(full)).toBe(true);
    expect(isClaim({ ...full, incidentOn: null, incidentPlace: null, cause: null, coverLimitCents: null, deductibleCents: null, assignBy: null, decideBy: null })).toBe(true);
    expect(isClaim(claimOf(7))).toBe(true);
  });

  it.each([
    { incidentOn: 20260630 },
    { incidentPlace: ["made up"] },
    { cause: 3 },
    { detailsVersion: 0 },
    { detailsVersion: 1.5 },
    { detailsVersion: "2" },
    { detailsVersion: null },
    { coverLimitCents: "5000000" },
    { deductibleCents: 0.5 },
    { assignBy: {} },
    { decideBy: false },
  ])("refuses a field of another type: %j", (wrong) => {
    expect(isClaim({ ...full, ...wrong })).toBe(false);
  });

  it("reads a page that says whether its API files with incident details, and refuses another type", () => {
    expect(isClaimPage({ data: [full], nextCursor: null, owner: null, incidentDetails: true })).toBe(true);
    expect(isClaimPage({ data: [full], nextCursor: null })).toBe(true);
    expect(isClaimPage({ data: [], nextCursor: null, incidentDetails: "yes" })).toBe(false);
  });

  it("places the API's message next to an incident input", () => {
    for (const field of ["incidentOn", "incidentPlace", "cause"]) expect(formErrorsFrom({ code: "bad_request", message: "Made-up message.", field })).toEqual({ [field]: "Made-up message." });
  });
});

describe("filing with incident details", () => {
  afterEach(() => vi.unstubAllGlobals());
  const input = { policyNumber: "RD-00000001", description: "Made up", amountCents: 100 };
  const incident = { incidentOn: "2026-06-30", incidentPlace: "Rainport ferry terminal", cause: "travel_disruption" };

  it("goes to its own address, with the facts beside the other fields and no incident key", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(claimOf(501), { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    expect(await fileClaim(2, { ...input, incident })).toEqual({ kind: "filed", claim: claimOf(501) });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method]).toEqual(["/api/v1/organisations/2/claim-filings", "POST"]);
    expect(JSON.parse(String(init?.body))).toEqual({
      policyNumber: "RD-00000001",
      description: "Made up",
      amountCents: 100,
      incidentOn: "2026-06-30",
      incidentPlace: "Rainport ferry terminal",
      cause: "travel_disruption",
    });
    expect(String(init?.body)).not.toContain('"incident"');
  });

  it("goes to the address of the claims without them", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(claimOf(501), { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    await fileClaim(2, input);
    expect([fetch.mock.calls[0]?.[0], fetch.mock.calls[0]?.[1]?.body]).toEqual(["/api/v1/organisations/2/claims", JSON.stringify(input)]);
  });

  it.each([
    ["an older API's catch-all", Response.json(errorOf("not_found", "Not found."), { status: 404 })],
    ["an address nobody answers", new Response("Not found", { status: 404 })],
  ])("files nothing and says so after %s", async (_name, response) => {
    vi.stubGlobal("fetch", vi.fn(async () => response));
    expect(await fileClaim(2, { ...input, incident })).toEqual({ kind: "incident-not-available" });
  });

  it("places a refused incident input next to it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(errorOf("bad_request", "Made-up message.", "cause"), { status: 400 })));
    expect(await fileClaim(2, { ...input, incident })).toEqual({ kind: "invalid", errors: { cause: "Made-up message." } });
  });
});

describe("a decision with the version of the incident details", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the version only when there is one", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ...claimOf(7), status: "approved" }));
    vi.stubGlobal("fetch", fetch);
    await decideClaim(2, 7, "approve", "Checks out.", 3);
    await decideClaim(2, 7, "approve", "", 1);
    await decideClaim(2, 7, "approve", "Checks out.");
    await decideClaim(2, 7, "approve", "", undefined);
    expect(fetch.mock.calls.map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ note: "Checks out.", detailsVersion: 3 }),
      JSON.stringify({ detailsVersion: 1 }),
      JSON.stringify({ note: "Checks out." }),
      JSON.stringify({}),
    ]);
  });

  it("reads a 400 to a decision that named the version as an older API, asks only once, and never sends it again without the version", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(errorOf("bad_request", "Made-up message."), { status: 400 }));
    vi.stubGlobal("fetch", fetch);
    expect(await decideClaim(2, 7, "approve", "Made-up note", 3)).toEqual({ kind: "older-api" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ note: "Made-up note", detailsVersion: 3 });
    expect(OLDER_API_DECISION).toContain("reload the page");
  });

  it("still reads a 400 for the note, or to a decision without a version, as a refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(errorOf("bad_request", "Made-up note message.", "note"), { status: 400 })));
    expect(await decideClaim(2, 7, "approve", "Made-up note", 3)).toEqual({ kind: "refused", message: "Made-up note message." });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(errorOf("bad_request", "Made-up message."), { status: 400 })));
    expect(await decideClaim(2, 7, "approve", "Made-up note")).toEqual({ kind: "refused", message: "Made-up message." });
  });

  it("tells details that changed from a claim decided first", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(errorOf("details_changed", "Made-up message."), { status: 409 })));
    expect(await decideClaim(2, 7, "approve", "", 1)).toEqual({ kind: "details-changed" });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(errorOf("already_decided", "Made-up message."), { status: 409 })));
    expect(await decideClaim(2, 7, "approve", "", 1)).toEqual({ kind: "already-decided" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("made up", { status: 409 })));
    expect(await decideClaim(2, 7, "approve", "")).toEqual({ kind: "already-decided" });
  });
});

describe("the stage of a claim and of a page", () => {
  it("may come with any text as the stage, or without one from an older API, but never as a number", () => {
    expect(isClaim({ ...claimOf(7), stage: "in_review" })).toBe(true);
    expect(isClaim({ ...claimOf(7), stage: "on_hold" })).toBe(true);
    expect(isClaim(claimOf(7))).toBe(true);
    expect(isClaim({ ...claimOf(7), stage: 3 })).toBe(false);
    expect(isClaim({ ...claimOf(7), stage: null })).toBe(false);
  });

  it("reads a page with a stage it applied, none, or none at all, but not one it does not know", () => {
    for (const stage of [undefined, null, "filed", "closed"]) {
      expect(isClaimPage({ data: [claimOf(1)], nextCursor: null, ...(stage === undefined ? {} : { stage }) })).toBe(true);
    }
    expect(isClaimPage({ data: [], nextCursor: null, stage: "done" })).toBe(false);
  });

  it.each([
    ["", undefined],
    ["?stage=in_review", "in_review"],
    ["?stage=paying&owner=mine", "paying"],
    ["?stage=In+review", undefined],
    ["?stage=done", undefined],
  ])("reads the stage filter of %j", (search, stage) => {
    expect(stageFromSearch(search)).toBe(stage);
  });

  it("keeps all three filters in the address, and reads them back", () => {
    const address = claimsAddress("approved", "mine", "paying");
    expect(address).toBe("/claims?status=approved&owner=mine&stage=paying");
    const search = address.slice(address.indexOf("?"));
    expect([statusFromSearch(search), ownerFromSearch(search), stageFromSearch(search)]).toEqual(["approved", "mine", "paying"]);
    expect(claimsAddress(undefined, undefined, "closed")).toBe("/claims?stage=closed");
  });

  it("asks the API for the stage filter", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ data: [], nextCursor: null, stage: "closed" }));
    vi.stubGlobal("fetch", fetch);
    await loadClaims(2, { stage: "closed", owner: "unassigned" }, new AbortController().signal);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims?owner=unassigned&stage=closed");
    vi.unstubAllGlobals();
  });

  it("shows no claims when the API did not apply the stage filter sent, as an older API that lists every claim", () => {
    const paying = { status: undefined, owner: undefined, stage: "paying" } as const;
    const older: Outcome<ClaimPage> = { kind: "loaded", value: { data: [claimOf(1)], nextCursor: null } };
    const other: Outcome<ClaimPage> = { kind: "loaded", value: { data: [claimOf(1)], nextCursor: null, stage: "closed" } };
    const applied: Outcome<ClaimPage> = { kind: "loaded", value: { data: [claimOf(1)], nextCursor: null, stage: "paying" } };
    expect(firstPage(older, paying)).toEqual({ kind: "stage-filter-not-available" });
    expect(firstPage(other, paying)).toEqual({ kind: "stage-filter-not-available" });
    expect(firstPage(applied, paying)).toMatchObject({ kind: "shown" });
    // Without a stage filter, an older API's page is shown as it is.
    expect(firstPage(older, { status: undefined, owner: undefined })).toMatchObject({ kind: "shown" });
    const shown: ListView = { kind: "shown", claims: [claimOf(2)], nextCursor: "c", more: "loading" };
    expect(appendPage(shown, older, paying)).toEqual({ kind: "stage-filter-not-available" });
    expect(appendPage(shown, applied, paying)).toMatchObject({ kind: "shown", claims: [claimOf(2), claimOf(1)] });
    expect(appendPage(shown, older)).toMatchObject({ kind: "shown" });
  });

  it("sends the stage with every page, and shows the claims only while the API applies it", async () => {
    const asked: { query: ListQuery; answer: (outcome: Outcome<ClaimPage>) => void }[] = [];
    const states: ListState[] = [];
    const paging = createClaimPager(
      (query) => new Promise<Outcome<ClaimPage>>((resolve) => asked.push({ query, answer: resolve })),
      (state) => states.push(state),
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    paging.start("2   in_review", { status: undefined, owner: undefined, stage: "in_review" });
    expect(asked[0]?.query).toEqual({ status: undefined, owner: undefined, stage: "in_review" });
    asked[0]?.answer({ kind: "loaded", value: { data: [claimOf(9)], nextCursor: "cursor-a", stage: "in_review" } });
    await settle();
    paging.more();
    expect(asked[1]?.query).toEqual({ status: undefined, owner: undefined, stage: "in_review", cursor: "cursor-a" });
    // An API rolled back meanwhile answers the next page without the stage.
    asked[1]?.answer({ kind: "loaded", value: { data: [claimOf(8)], nextCursor: null } });
    await settle();
    expect(states.at(-1)?.view).toEqual({ kind: "stage-filter-not-available" });
  });
});
