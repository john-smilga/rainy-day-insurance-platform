import { api } from "./api";
import { bodyOf } from "./claims";
import { fileSize, kindOf } from "./documents";
import { money } from "./money";

/** Who made a change: a person of the organisation, the system itself, or nobody the database was told of. */
export type HistoryActor = { kind: "person"; id: number } | { kind: "system" } | { kind: "unknown" };

/** One change of a claim, as the API gives it. The values are only those the API lets out for each kind of change. */
export interface HistoryEntry {
  id: string;
  action: string;
  occurredAt: string;
  actor: HistoryActor;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export type HistoryPerson = { id: number; name: string };

export interface HistoryPage {
  data: HistoryEntry[];
  /** The names of the people the page mentions. */
  people: HistoryPerson[];
  nextCursor: string | null;
}

function fieldsOf(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? new Map(Object.entries(value)) : undefined;
}

const isPositiveId = (value: unknown): value is number => Number.isInteger(value) && typeof value === "number" && value > 0;

const isValues = (value: unknown) => value === null || fieldsOf(value) !== undefined;

function isActor(value: unknown): value is HistoryActor {
  const fields = fieldsOf(value);
  const kind = fields?.get("kind");
  if (kind === "person") return isPositiveId(fields?.get("id"));
  return kind === "system" || kind === "unknown";
}

function isEntry(value: unknown): value is HistoryEntry {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  const id = fields.get("id");
  const occurredAt = fields.get("occurredAt");
  return (
    typeof id === "string" &&
    /^[1-9]\d*$/.test(id) &&
    typeof fields.get("action") === "string" &&
    typeof occurredAt === "string" &&
    !Number.isNaN(Date.parse(occurredAt)) &&
    isActor(fields.get("actor")) &&
    isValues(fields.get("before")) &&
    isValues(fields.get("after"))
  );
}

function isPerson(value: unknown): value is HistoryPerson {
  const fields = fieldsOf(value);
  return fields !== undefined && isPositiveId(fields.get("id")) && typeof fields.get("name") === "string";
}

/** Whether the envelope is a page. The values inside each entry are read one by one later, where a wrong one counts as missing. */
export function isHistoryPage(value: unknown): value is HistoryPage {
  const fields = fieldsOf(value);
  const data = fields?.get("data");
  const people = fields?.get("people");
  const nextCursor = fields?.get("nextCursor");
  return Array.isArray(data) && data.every(isEntry) && Array.isArray(people) && people.every(isPerson) && (nextCursor === null || typeof nextCursor === "string");
}

/**
 * What a page of the history came to, with the moment it arrived. "not-available" is any 404: the claim itself was
 * just loaded, so a 404 here is an API without the history, such as an older one.
 */
export type HistoryOutcome = { kind: "loaded"; page: HistoryPage; at: number } | { kind: "signed-out" } | { kind: "not-available" } | { kind: "failed" };

const TIMEOUT_MS = 8_000;

export async function loadHistory(organisationId: number, claimId: number, cursor: string | null, signal: AbortSignal, now: () => number = Date.now): Promise<HistoryOutcome> {
  const query = cursor === null ? "" : `?${new URLSearchParams({ cursor }).toString()}`;
  try {
    const response = await api(`/api/v1/organisations/${organisationId}/claims/${claimId}/history${query}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404) return { kind: "not-available" };
    const body = await bodyOf(response);
    return response.ok && isHistoryPage(body) ? { kind: "loaded", page: body, at: now() } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

export const UNKNOWN = "Unknown";

/** The name of a person of the page, by id, or "Unknown" when the page does not name them. */
export function nameOf({ people }: { people: readonly HistoryPerson[] }): (id: number) => string {
  const names = new Map(people.map((person) => [person.id, person.name]));
  return (id) => names.get(id) ?? UNKNOWN;
}

export function actorName({ actor }: Pick<HistoryEntry, "actor">, name: (id: number) => string): string {
  if (actor.kind === "person") return name(actor.id);
  return actor.kind === "system" ? "System" : UNKNOWN;
}

const valueOf = (values: Record<string, unknown> | null, key: string): unknown => (values !== null && Object.hasOwn(values, key) ? values[key] : undefined);

const textOf = (values: Record<string, unknown> | null, key: string): string | undefined => {
  const value = valueOf(values, key);
  return typeof value === "string" && value !== "" ? value : undefined;
};

const wholeOf = (values: Record<string, unknown> | null, key: string): number | undefined => {
  const value = valueOf(values, key);
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
};

/** An owner: a person's id, null for nobody, or undefined when the value is missing or wrong. */
const ownerOf = (values: Record<string, unknown> | null): number | null | undefined => {
  const value = valueOf(values, "ownerId");
  return value === null || isPositiveId(value) ? value : undefined;
};

/** A change as a sentence a person can read, with a second line of detail where there is one. Never a key or raw JSON. */
export function describeEntry(entry: HistoryEntry, name: (id: number) => string): { text: string; detail?: string } {
  const actor = actorName(entry, name);
  const { before, after } = entry;
  switch (entry.action) {
    case "claim.filed": {
      const amount = wholeOf(after, "amountCents");
      const reportedOn = textOf(after, "reportedOn");
      const channel = textOf(after, "channel");
      const text = `${actor} filed the claim.`;
      return amount !== undefined && reportedOn !== undefined && channel !== undefined ? { text, detail: `${money(amount)}, reported on ${reportedOn} through ${channel}.` } : { text };
    }
    case "claim.decided": {
      const status = textOf(after, "status");
      const text = status === "approved" ? `${actor} approved the claim.` : status === "rejected" ? `${actor} rejected the claim.` : `${actor} changed the decision.`;
      const note = textOf(after, "decisionNote");
      return note === undefined ? { text } : { text, detail: `Note: ${note}` };
    }
    case "claim.owner_changed":
      return { text: ownerSentence(entry, actor, ownerOf(before), ownerOf(after), name) };
    case "document.uploaded": {
      const contentType = textOf(after, "contentType");
      const size = wholeOf(after, "sizeBytes");
      const text = `${actor} uploaded ${textOf(after, "fileName") ?? "a document"}.`;
      return contentType !== undefined && size !== undefined ? { text, detail: `${kindOf(contentType)}, ${fileSize(size)}` } : { text };
    }
    case "claim.recorded": {
      const status = textOf(after, "status");
      const owner = ownerOf(after);
      const text = `${actor} recorded the claim when its history began.`;
      return status !== undefined && owner !== undefined ? { text, detail: `Status ${status}, owner ${owner === null ? "Unassigned" : name(owner)}.` } : { text };
    }
    case "document.recorded":
      return { text: `${actor} recorded ${textOf(after, "fileName") ?? "a document"} when the history began.` };
    default:
      return { text: `${actor} changed the claim.` };
  }
}

function ownerSentence(entry: HistoryEntry, actor: string, previous: number | null | undefined, next: number | null | undefined, name: (id: number) => string): string {
  if (previous === undefined || next === undefined) return `${actor} changed the owner.`;
  if (previous === null && next !== null) {
    const own = entry.actor.kind === "person" && entry.actor.id === next;
    return own ? `${actor} took the claim.` : `${actor} assigned the claim to ${name(next)}.`;
  }
  if (previous === null) return `${actor} changed the owner.`;
  return next === null ? `${actor} unassigned ${name(previous)}.` : `${actor} reassigned the claim from ${name(previous)} to ${name(next)}.`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** How long ago, from `now`. Under a minute, or a moment ahead from a clock that is off, is "just now". */
export function relativeTime(occurredAt: string, now: number): string {
  const ago = now - Date.parse(occurredAt);
  if (!(ago >= MINUTE)) return "just now";
  if (ago < HOUR) return relative.format(-Math.floor(ago / MINUTE), "minute");
  if (ago < DAY) return relative.format(-Math.floor(ago / HOUR), "hour");
  const days = Math.floor(ago / DAY);
  if (days < 30) return relative.format(-days, "day");
  if (days < 365) return relative.format(-Math.floor(days / 30), "month");
  return relative.format(-Math.floor(days / 365), "year");
}

const exact = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** The moment in UTC, as every other date of the claim page, such as "21 Dec 2026, 14:05 UTC". */
export const exactTime = (occurredAt: string) => `${exact.format(new Date(occurredAt))} UTC`;

/** An entry with the moment the page that brought it arrived, which its relative time is counted from. */
export type ShownEntry = { entry: HistoryEntry; at: number };

/**
 * What the panel shows. `refreshing` is a first page being loaded again while the entries stay. `more` is the state of
 * the older page asked for.
 */
export type HistoryView =
  | "loading"
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "failed" }
  | { kind: "loaded"; entries: ShownEntry[]; people: HistoryPerson[]; nextCursor: string | null; refreshing: boolean; more: "idle" | "loading" | "failed" };

/** The view of a first page. */
export function firstHistory(outcome: HistoryOutcome): HistoryView {
  if (outcome.kind !== "loaded") return { kind: outcome.kind };
  const { page, at } = outcome;
  return { kind: "loaded", entries: page.data.map((entry) => ({ entry, at })), people: page.people, nextCursor: page.nextCursor, refreshing: false, more: "idle" };
}

/** Adds an older page below the entries shown, with the people of both. A failure keeps them, and lets the person try again. */
export function appendHistory(view: HistoryView, outcome: HistoryOutcome): HistoryView {
  if (view === "loading" || view.kind !== "loaded") return view;
  if (outcome.kind === "signed-out") return { kind: "signed-out" };
  if (outcome.kind !== "loaded") return { ...view, more: "failed" };
  const { page, at } = outcome;
  const shown = new Set(view.entries.map(({ entry }) => entry.id));
  const people = new Map([...view.people, ...page.people].map((person) => [person.id, person]));
  return {
    ...view,
    entries: [...view.entries, ...page.data.filter((entry) => !shown.has(entry.id)).map((entry) => ({ entry, at }))],
    people: [...people.values()].toSorted((first, second) => first.id - second.id),
    nextCursor: page.nextCursor,
    more: "idle",
  };
}

/**
 * The history of one claim, and which first page it came from. `wanted` is what the first page was asked for: the load
 * of the claim it follows and the tries.
 */
export type HistoryState = { key: string; generation: number; wanted: string; view: HistoryView };

/** A question for an older page: the history it was asked for, and the cursor it was asked with. */
export type OlderRequest = { key: string; generation: number; cursor: string };

/**
 * What the first page is asked for: the load of the claim it follows, the tries after a failure and the uploads
 * confirmed on the page. A change of any of them loads the first page again.
 */
export const historyWanted = (loadedAt: number, tries: number, uploads: number) => `${loadedAt} ${tries} ${uploads}`;

/** The state after a first page arrived. Each one is a new generation, so an older page asked before it is dropped. */
export function arrivedHistory(state: HistoryState | undefined, key: string, wanted: string, outcome: HistoryOutcome): HistoryState {
  return { key, generation: (state?.generation ?? 0) + 1, wanted, view: firstHistory(outcome) };
}

/** What the panel shows now: nothing of another claim, and the entries kept while their first page loads again. */
export function shownHistory(state: HistoryState | undefined, key: string, wanted: string): HistoryView {
  if (state === undefined || state.key !== key) return "loading";
  if (state.wanted === wanted) return state.view;
  return state.view !== "loading" && state.view.kind === "loaded" ? { ...state.view, refreshing: true } : "loading";
}

/** Starts asking for an older page, when one can be asked for now: never while the first page loads again. */
export function startOlder(state: HistoryState | undefined, key: string, wanted: string): { state: HistoryState; request: OlderRequest } | undefined {
  const view = shownHistory(state, key, wanted);
  if (state === undefined || view === "loading" || view.kind !== "loaded" || view.refreshing || view.nextCursor === null || view.more === "loading") return undefined;
  return { state: { ...state, view: { ...view, more: "loading" } }, request: { key: state.key, generation: state.generation, cursor: view.nextCursor } };
}

/** Adds an older page only to the history that asked for it, while that history still ends at the same cursor. */
export function finishOlder(state: HistoryState, request: OlderRequest, outcome: HistoryOutcome): HistoryState {
  const { view } = state;
  const current = state.key === request.key && state.generation === request.generation && view !== "loading" && view.kind === "loaded" && view.nextCursor === request.cursor;
  return current ? { ...state, view: appendHistory(view, outcome) } : state;
}
