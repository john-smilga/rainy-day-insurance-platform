import { afterEach, expect, it, vi } from "vitest";
import { loadOverview } from "./overview";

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

it("also takes the channel of a claim, which an older API does not send", async () => {
  const answer = { ...overview, latestClaims: overview.latestClaims.map((claim) => ({ ...claim, channel: "phone" })) };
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
  ["a company without numbers", () => Response.json({ ...overview, companies: [{ name: "Puddle Mutual" }] })],
])("gives nothing for %s", async (_name, answer) => {
  expect(await load(async () => answer())).toBeUndefined();
});

it("gives nothing when the network fails", async () => {
  expect(await load(() => Promise.reject(new TypeError("made up")))).toBeUndefined();
});
