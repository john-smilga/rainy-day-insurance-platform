// The sentences of a claim's history, as the web app's history panel words them, for the history file. The web app
// keeps its own copy; both test files check the same examples, so the two stay alike.

import type { HistoryEntry } from "./history.js";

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
