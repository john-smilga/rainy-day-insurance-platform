import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOverview, overviewSource } from "./overview";

const overview = {
  companies: [{ name: "Puddle Mutual", policies: 3, claims: 1, claimedCents: 12_300 }],
  latestClaims: [
    { policyNumber: "RD-00000001", company: "Puddle Mutual", description: "Made up", status: "open", amountCents: 12_300, reportedOn: "2026-07-01" },
  ],
};
const load = (answer: () => Promise<Response>) => {
  vi.stubGlobal("fetch", answer);
  return loadOverview(new AbortController().signal);
};

afterEach(() => vi.unstubAllGlobals());

it("gives what the API says", async () => {
  expect(await load(async () => Response.json(overview))).toEqual(overview);
});

it("asks the public address when no organisation is named", async () => {
  const fake = vi.fn(async (_url: string) => Response.json(overview));
  vi.stubGlobal("fetch", fake);
  await loadOverview(new AbortController().signal);
  expect(fake.mock.calls[0]?.[0]).toBe("/api/overview");
});

it("also takes the channel of a claim, which an older API does not send", async () => {
  const answer = { ...overview, latestClaims: overview.latestClaims.map((claim) => ({ ...claim, channel: "phone" })) };
  expect(await load(async () => Response.json(answer))).toEqual(answer);
});

it("also takes the id of a claim, which an older API does not send", async () => {
  const answer = { ...overview, latestClaims: overview.latestClaims.map((claim) => ({ ...claim, id: 4 })) };
  expect(await load(async () => Response.json(answer))).toEqual(answer);
});

it.each(["2026-07-09", null])("takes %j as the day of decision", async (decidedOn) => {
  const answer = { ...overview, latestClaims: overview.latestClaims.map((claim) => ({ ...claim, decidedOn })) };
  expect(await load(async () => Response.json(answer))).toEqual(answer);
});

it.each([
  ["an error", () => Response.json(overview, { status: 503 })],
  ["a web page", () => new Response("<!doctype html>")],
  ["an answer without claims", () => Response.json({ companies: [] })],
  ["a channel that is no text", () => Response.json({ ...overview, latestClaims: overview.latestClaims.map((claim) => ({ ...claim, channel: 1 })) })],
  ["a day of decision that is no text", () => Response.json({ ...overview, latestClaims: overview.latestClaims.map((claim) => ({ ...claim, decidedOn: 1 })) })],
  ["an id that is not a whole number", () => Response.json({ ...overview, latestClaims: overview.latestClaims.map((claim) => ({ ...claim, id: "4" })) })],
  ["a company without numbers", () => Response.json({ ...overview, companies: [{ name: "Puddle Mutual" }] })],
])("gives nothing for %s", async (_name, answer) => {
  expect(await load(async () => answer())).toBeUndefined();
});

it("gives nothing when the network fails", async () => {
  expect(await load(() => Promise.reject(new TypeError("made up")))).toBeUndefined();
});

describe("overviewSource", () => {
  it("picks the organisation of the person who is signed in", () => {
    expect(overviewSource({ kind: "signed-in", name: "Jordan Example", organisation: { id: 1, name: "Umbrella & Sons" } })).toEqual({ kind: "organisation", id: 1, name: "Umbrella & Sons" });
  });

  it.each([
    ["signed out", { kind: "signed-out" }],
    ["without sign-in", { kind: "unavailable" }],
    ["signed in with an older API that names no organisation", { kind: "signed-in", name: "Jordan Example" }],
  ] as const)("picks the public overview %s", (_name, session) => {
    expect(overviewSource(session)).toEqual({ kind: "public" });
  });

  it("never picks the public overview for someone the new API names without an organisation", () => {
    expect(overviewSource({ kind: "signed-in", name: "Riley Example", organisation: null })).toEqual({ kind: "no-organisation" });
    expect(overviewSource({ kind: "signed-in", name: "Riley Example", organisation: "unavailable" })).toEqual({ kind: "organisation-unavailable" });
  });

  it("picks nothing while the session is asked", () => {
    expect(overviewSource("loading")).toBeUndefined();
  });
});

describe("the overview of an organisation", () => {
  it("is asked for at its own address", async () => {
    const fake = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(overview));
    vi.stubGlobal("fetch", fake);
    expect(await loadOverview(new AbortController().signal, { kind: "organisation", id: 1, name: "Puddle Mutual" })).toEqual(overview);
    expect(fake.mock.calls[0]?.[0]).toBe("/api/v1/organisations/1/overview");
  });

  it("gives nothing when the API refuses it", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ status: "not found" }, { status: 404 }));
    expect(await loadOverview(new AbortController().signal, { kind: "organisation", id: 2, name: "Puddle Mutual" })).toBeUndefined();
  });
});
