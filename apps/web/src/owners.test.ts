import { afterEach, describe, expect, it, vi } from "vitest";
import type { Claim } from "./claims";
import { assignClaim, loadOwners, takeClaim } from "./owners";

const claimOf = (id: number, ownerId: number | null): Claim => ({
  id,
  policyNumber: `RD-${String(id).padStart(8, "0")}`,
  product: "home",
  holderName: "Ada Rainwater",
  description: "The cellar was flooded",
  status: "open",
  amountCents: 10_000,
  reportedOn: "2026-07-01",
  channel: "web",
  decidedOn: null,
  owner: ownerId === null ? null : "Made-up Owner",
  ownerId,
  assignedBy: "Jordan Made-up",
  assignedOn: "2026-12-20",
});

const errorOf = (code: string, message: string, field?: string) => ({ error: { code, message, ...(field ? { field } : {}) } });

function answering(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("taking a claim", () => {
  it("asks for the claim and confirms it only when the answer names the person as owner", async () => {
    const fetch = answering(async () => Response.json(claimOf(7, 3)));
    expect(await takeClaim(1, 7, 3)).toEqual({ kind: "assigned", claim: claimOf(7, 3) });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/1/claims/7/take", "POST", "{}"]);
  });

  it.each([
    ["another claim", claimOf(8, 3)],
    ["another owner", claimOf(7, 4)],
    ["no owner", claimOf(7, null)],
  ])("is unconfirmed when a 200 answer holds %s", async (_name, claim) => {
    answering(async () => Response.json(claim));
    expect(await takeClaim(1, 7, 3)).toEqual({ kind: "unconfirmed" });
  });

  it("is unconfirmed without a known person id", async () => {
    answering(async () => Response.json(claimOf(7, 3)));
    expect(await takeClaim(1, 7, undefined)).toEqual({ kind: "unconfirmed" });
    expect(await takeClaim(1, 7, null)).toEqual({ kind: "unconfirmed" });
  });
});

describe("assigning a claim", () => {
  it("sends the new owner with the owner that was seen, and confirms only that owner", async () => {
    const fetch = answering(async () => Response.json(claimOf(7, 4)));
    expect(await assignClaim(1, 7, 4, 3)).toEqual({ kind: "assigned", claim: claimOf(7, 4) });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.body]).toEqual(["/api/v1/organisations/1/claims/7/assign", '{"ownerId":4,"currentOwnerId":3}']);
  });

  it("confirms an unassignment only with no owner, and not from an answer without the owner field", async () => {
    answering(async () => Response.json(claimOf(7, null)));
    expect((await assignClaim(1, 7, null, 3)).kind).toBe("assigned");
    const { ownerId: _id, ...older } = claimOf(7, null);
    answering(async () => Response.json(older));
    expect(await assignClaim(1, 7, null, 3)).toEqual({ kind: "unconfirmed" });
    answering(async () => Response.json(claimOf(7, 3)));
    expect(await assignClaim(1, 7, null, 3)).toEqual({ kind: "unconfirmed" });
  });

  it.each([
    ["someone changed the owner first", async () => Response.json(errorOf("owner_changed", "Changed."), { status: 409 }), { kind: "owner-changed" }],
    ["an older API without owners", async () => Response.json(errorOf("not_found", "Not found."), { status: 404 }), { kind: "not-available" }],
    ["the session ended", async () => new Response(null, { status: 401 }), { kind: "signed-out" }],
    ["a wrong body", async () => Response.json(errorOf("bad_request", "Reload.", "ownerId"), { status: 400 }), { kind: "refused", message: "Reload." }],
    ["the role may not assign", async () => Response.json(errorOf("not_permitted", "Your role does not allow this."), { status: 403 }), { kind: "refused", message: "Your role does not allow this." }],
    ["an owner who cannot own claims", async () => Response.json(errorOf("unknown_owner", "Choose someone else."), { status: 422 }), { kind: "unknown-owner", message: "Choose someone else." }],
    ["another refusal with the same status", async () => Response.json(errorOf("bad_request", "Check the form."), { status: 422 }), { kind: "refused", message: "Check the form." }],
    ["the database is out", async () => Response.json(errorOf("unavailable", "Not now."), { status: 503 }), { kind: "unconfirmed" }],
    ["a gateway gives up waiting", async () => new Response("<html>made up</html>", { status: 504 }), { kind: "unconfirmed" }],
    ["the answer cannot be read", async () => new Response("made up", { status: 200 }), { kind: "unconfirmed" }],
    ["the connection drops", () => Promise.reject(new TypeError("made-up failure")), { kind: "unconfirmed" }],
  ])("tells when %s, for a take and an assignment alike", async (_name, answer, result) => {
    answering(answer);
    expect(await assignClaim(1, 7, 4, 3)).toEqual(result);
    expect(await takeClaim(1, 7, 4)).toEqual(result);
  });
});

describe("the list of possible owners", () => {
  it("loads the people with their ids, names and roles", async () => {
    const owners = [
      { id: 3, name: "Avery Made-up", role: "handler" },
      { id: 4, name: "Morgan Made-up", role: "adjuster" },
    ];
    const fetch = answering(async () => Response.json({ data: owners }));
    expect(await loadOwners(1, new AbortController().signal)).toEqual({ kind: "loaded", value: owners });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/1/claim-owners");
  });

  it.each([
    ["no list", { data: "made up" }],
    ["a person without a name", { data: [{ id: 3, role: "handler" }] }],
    ["an id as text", { data: [{ id: "3", name: "Avery Made-up", role: "handler" }] }],
    ["a bare list", [{ id: 3, name: "Avery Made-up", role: "handler" }]],
    ["an id of 0", { data: [{ id: 0, name: "Avery Made-up", role: "handler" }] }],
    ["an id of -1", { data: [{ id: -1, name: "Avery Made-up", role: "handler" }] }],
    ["an id with a fraction", { data: [{ id: 3.5, name: "Avery Made-up", role: "handler" }] }],
  ])("fails on an answer with %s", async (_name, body) => {
    answering(async () => Response.json(body));
    expect(await loadOwners(1, new AbortController().signal)).toEqual({ kind: "failed" });
  });

  it("tells a refusal, an older API and an ended session apart from a list", async () => {
    answering(async () => Response.json(errorOf("not_permitted", "No."), { status: 403 }));
    expect((await loadOwners(1, new AbortController().signal)).kind).toBe("failed");
    answering(async () => new Response("Not found", { status: 404 }));
    expect((await loadOwners(1, new AbortController().signal)).kind).toBe("not-available");
    answering(async () => new Response(null, { status: 401 }));
    expect((await loadOwners(1, new AbortController().signal)).kind).toBe("signed-out");
  });
});
