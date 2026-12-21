// The sentences of a claim's history, as the web app's history panel words them, for the history file. The web app
// keeps its own copy; both test files check the same examples, so the two stay alike.

import type { Cause } from "./claims.js";
import type { HistoryEntry } from "./history.js";
import { type Stage, STAGE_LABELS } from "./stages.js";

export const UNKNOWN = "Unknown";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** An amount in cents, as dollars, such as "$1,234.56". */
export const money = (cents: number) => dollars.format(cents / 100);

/** A size such as "820 KB" or "4.2 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The kind of a document in plain words. */
export const kindOf = (contentType: string) => (contentType === "application/pdf" ? "PDF" : contentType.startsWith("image/") ? "Image" : "File");

/** The words of each cause. */
export const CAUSE_LABELS: Record<Cause, string> = {
  storm: "Storm, wind or hail",
  flood: "Flood",
  water_leak: "Water leak",
  fire: "Fire or smoke",
  theft: "Theft or break-in",
  collision: "Collision",
  accidental_damage: "Accidental damage",
  illness_or_injury: "Illness or injury",
  travel_disruption: "Travel disruption",
  lost_luggage: "Lost or delayed luggage",
  other: "Something else",
};

const isCause = (value: string): value is Cause => Object.hasOwn(CAUSE_LABELS, value);

/** A cause in words. One this code does not know, as one added later, shows as its value with spaces. */
export const causeLabel = (value: string) => (isCause(value) ? CAUSE_LABELS[value] : value.replaceAll("_", " "));

const isStage = (value: string): value is Stage => Object.hasOwn(STAGE_LABELS, value);

/** A stage in words. One this code does not know, as one added later, shows as its value with spaces, first letter capital. */
export function stageLabel(value: string): string {
  if (isStage(value)) return STAGE_LABELS[value];
  const words = value.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** Who made the change: a person's name, "System", or "Unknown". */
export function actorName({ actor }: Pick<HistoryEntry, "actor">, name: (id: number) => string): string {
  if (actor.kind === "person") return name(actor.id);
  return actor.kind === "system" ? "System" : UNKNOWN;
}

const isPositiveId = (value: unknown): value is number => Number.isInteger(value) && typeof value === "number" && value > 0;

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

/** The recorded incident facts of a filing, in the order day, place, cause, each only when it is there. */
function filedFacts(after: Record<string, unknown> | null): string {
  const day = textOf(after, "incidentOn");
  const place = textOf(after, "incidentPlace");
  const cause = textOf(after, "cause");
  return [day && ` Incident on ${day}.`, place && ` Place: ${place}.`, cause && ` Cause: ${causeLabel(cause)}.`].filter(Boolean).join("");
}

const NOT_RECORDED = "not recorded";

/** One part for each incident fact that changed, in the order day, place, cause. */
function changedFacts(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string {
  const changed = (key: string) => valueOf(before, key) !== undefined || valueOf(after, key) !== undefined;
  const word = (values: Record<string, unknown> | null, key: string, label: (text: string) => string = (text) => text) => {
    const text = textOf(values, key);
    return text === undefined ? NOT_RECORDED : label(text);
  };
  const parts = [
    changed("incidentOn") ? `Date of the incident: ${word(before, "incidentOn")} to ${word(after, "incidentOn")}.` : undefined,
    changed("incidentPlace") ? `Place: ${word(before, "incidentPlace")} to ${word(after, "incidentPlace")}.` : undefined,
    changed("cause") ? `Cause: ${word(before, "cause", causeLabel)} to ${word(after, "cause", causeLabel)}.` : undefined,
  ];
  return parts.filter((part) => part !== undefined).join(" ");
}

/** The condition an entry is about, by its title in quotes, from the values after or else before, or "a condition". */
const conditionNamed = (after: Record<string, unknown> | null, before: Record<string, unknown> | null = null) => {
  const title = textOf(after, "title") ?? textOf(before, "title");
  return title === undefined ? "a condition" : `the condition "${title}"`;
};

/** The document an entry is about, by its file name in quotes, or "a document". */
const documentNamed = (after: Record<string, unknown> | null) => {
  const fileName = textOf(after, "fileName");
  return fileName === undefined ? "a document" : `the document "${fileName}"`;
};

/** An owner of a condition in words: a name, or "Unassigned" for nobody. */
const conditionOwner = (owner: number | null | undefined, name: (id: number) => string) => (owner === null ? "Unassigned" : owner === undefined ? undefined : name(owner));

/** A due day in words, "no due date" without one. */
const dueWords = (values: Record<string, unknown> | null) => textOf(values, "dueOn") ?? "no due date";

/**
 * The detail of a new condition: whether it came from the library, whether it blocks, its owner, its due day and its
 * reason, each only when known.
 */
function addedDetail(after: Record<string, unknown> | null, name: (id: number) => string): string {
  const blocking = valueOf(after, "blocking");
  const owner = conditionOwner(ownerOf(after), name);
  const reason = textOf(after, "reason");
  const parts = [
    wholeOf(after, "templateId") === undefined ? undefined : "From the library.",
    blocking === true ? "Blocking." : blocking === false ? "Not blocking." : undefined,
    owner === undefined ? undefined : `Owner: ${owner}.`,
    `Due: ${dueWords(after)}.`,
    reason === undefined ? undefined : `Reason: ${reason}`,
  ];
  return parts.filter((part) => part !== undefined).join(" ");
}

/** A move of a condition's status, by where it went and, for a move back to open, where it came from. */
function conditionMoveSentence(actor: string, named: string, from: string | undefined, to: string | undefined): string {
  if (to === "received") return `${actor} marked ${named} as received.`;
  if (to === "cleared") return `${actor} cleared ${named}.`;
  if (to === "waived") return `${actor} waived ${named}.`;
  if (to === "open" && from === "received") return `${actor} sent ${named} back to open.`;
  if (to === "open" && (from === "cleared" || from === "waived")) return `${actor} reopened ${named}.`;
  return `${actor} changed ${named}.`;
}

/** One part for the owner and one for the due day of a condition, each only when it changed. */
function conditionChanges(before: Record<string, unknown> | null, after: Record<string, unknown> | null, name: (id: number) => string): string {
  const changed = (key: string) => valueOf(before, key) !== undefined || valueOf(after, key) !== undefined;
  const owner = (values: Record<string, unknown> | null) => conditionOwner(ownerOf(values), name) ?? UNKNOWN;
  const parts = [
    changed("ownerId") ? `Owner: ${owner(before)} to ${owner(after)}.` : undefined,
    changed("dueOn") ? `Due: ${dueWords(before)} to ${dueWords(after)}.` : undefined,
  ];
  return parts.filter((part) => part !== undefined).join(" ");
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
      const base = amount !== undefined && reportedOn !== undefined && channel !== undefined ? `${money(amount)}, reported on ${reportedOn} through ${channel}.` : "";
      const detail = `${base}${filedFacts(after)}`.trim();
      return detail === "" ? { text } : { text, detail };
    }
    case "claim.details_changed": {
      const text = `${actor} changed the incident details.`;
      const detail = changedFacts(before, after);
      return detail === "" ? { text } : { text, detail };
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
      const stage = textOf(after, "stage");
      const text = `${actor} recorded the claim when its history began.`;
      if (status === undefined || owner === undefined) return { text };
      const ownerName = owner === null ? "Unassigned" : name(owner);
      return { text, detail: stage === undefined ? `Status ${status}, owner ${ownerName}.` : `Status ${status}, stage ${stageLabel(stage)}, owner ${ownerName}.` };
    }
    case "claim.stage_changed": {
      const from = textOf(before, "stage");
      const to = textOf(after, "stage");
      if (from === undefined || to === undefined) return { text: `${actor} changed the stage.` };
      return { text: `${actor} moved the claim to ${stageLabel(to)}.`, detail: `From ${stageLabel(from)}.` };
    }
    case "document.recorded":
      return { text: `${actor} recorded ${textOf(after, "fileName") ?? "a document"} when the history began.` };
    case "condition.added":
      return { text: `${actor} added ${conditionNamed(after)}.`, detail: addedDetail(after, name) };
    case "condition.status_changed": {
      const text = conditionMoveSentence(actor, conditionNamed(after, before), textOf(before, "status"), textOf(after, "status"));
      const note = textOf(after, "statusNote");
      return note === undefined ? { text } : { text, detail: `Note: ${note}` };
    }
    case "condition.details_changed": {
      const text = `${actor} changed ${conditionNamed(after, before)}.`;
      const detail = conditionChanges(before, after, name);
      return detail === "" ? { text } : { text, detail };
    }
    case "condition.document_linked":
      return { text: `${actor} linked ${documentNamed(after)} to ${conditionNamed(after)}.` };
    case "condition.document_unlinked":
      return { text: `${actor} removed ${documentNamed(after)} from ${conditionNamed(after)}.` };
    // Never the text of the note: the history may be shown outside the claims team.
    case "note.added":
      return { text: wholeOf(after, "correctsId") === undefined ? `${actor} added a note.` : `${actor} added a correction of an earlier note.` };
    default:
      return { text: `${actor} changed the claim.` };
  }
}
