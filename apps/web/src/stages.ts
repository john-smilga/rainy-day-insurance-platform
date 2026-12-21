import { api } from "./api";
import { bodyOf, type Claim, isClaim, readApiError } from "./claims";
import type { Permission } from "./session";

/** The stages of a claim, in the order of its handling. The API keeps the same list. */
export const STAGES = ["filed", "gathering_evidence", "in_review", "decided", "paying", "closed"] as const;
export type Stage = (typeof STAGES)[number];

const LABELS: Record<Stage, string> = {
  filed: "Filed",
  gathering_evidence: "Gathering evidence",
  in_review: "In review",
  decided: "Decided",
  paying: "Paying",
  closed: "Closed",
};

export const isStage = (value: unknown): value is Stage => STAGES.some((stage) => stage === value);

/** A stage in words. One this app does not know, as one added later, shows as its value with spaces, first letter capital. */
export function stageLabel(value: string): string {
  if (isStage(value)) return LABELS[value];
  const words = value.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

type StageColor = "amber" | "orange" | "sky" | "indigo" | "lime" | "zinc";

const COLORS: Record<Stage, StageColor> = { filed: "amber", gathering_evidence: "orange", in_review: "sky", decided: "indigo", paying: "lime", closed: "zinc" };

/** The colour of a stage's badge, zinc for one this app does not know. */
export const stageColor = (value: string): StageColor => (isStage(value) ? COLORS[value] : "zinc");

/** A move people may make, with the status a claim needs for it, if any, and the permission it needs. */
export type StageMove = { from: Stage; to: Stage; status: "approved" | "rejected" | null; permission: Extract<Permission, "claims.stage" | "claims.close"> };

/** The moves of the API, in its order. Nobody moves a claim to decided: only a decision does. */
export const STAGE_MOVES: readonly StageMove[] = [
  { from: "filed", to: "gathering_evidence", status: null, permission: "claims.stage" },
  { from: "filed", to: "in_review", status: null, permission: "claims.stage" },
  { from: "gathering_evidence", to: "in_review", status: null, permission: "claims.stage" },
  { from: "in_review", to: "gathering_evidence", status: null, permission: "claims.stage" },
  { from: "decided", to: "paying", status: "approved", permission: "claims.close" },
  { from: "decided", to: "closed", status: "rejected", permission: "claims.close" },
  { from: "paying", to: "closed", status: null, permission: "claims.close" },
];

/** The moves from the claim's stage that fit its status and that the person may make. None for a claim without a stage. */
export function movesFor(claim: Pick<Claim, "stage" | "status">, allows: (permission: StageMove["permission"]) => boolean): StageMove[] {
  return STAGE_MOVES.filter((move) => move.from === claim.stage && (move.status === null || move.status === claim.status) && allows(move.permission));
}

/**
 * What a move came to. "stage-changed" is someone who moved the claim first: it is loaded again. "not-available" is any
 * 404: the claim was just loaded, so a 404 is an API without stages, such as an older one. "unconfirmed" is an answer
 * that never came, or one that is no clear refusal, such as a server error: the move may have been made.
 */
export type StageResult =
  | { kind: "moved"; claim: Claim }
  | { kind: "stage-changed" }
  | { kind: "refused"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

export const STAGE_CHANGED = "Someone moved this claim first. It now shows the stage it is in.";
export const STAGES_NOT_AVAILABLE = "Moving stages is not available right now.";
export const STAGE_UNCONFIRMED = "We could not confirm the move. Reload the page to see whether it was made.";

const TIMEOUT_MS = 8_000;

/** Moves a claim to `to` from the stage that was seen. Only the claim asked about, at the stage asked for, confirms it. */
export async function moveStage(organisationId: number, claimId: number, to: Stage, from: Stage): Promise<StageResult> {
  let response: Response;
  try {
    response = await api(`/api/v1/organisations/${organisationId}/claims/${claimId}/stage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stage: to, currentStage: from }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // A time limit or a dropped connection: the API may have made the move all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const answer = await bodyOf(response);
  if (response.ok) return isClaim(answer) && answer.id === claimId && answer.stage === to ? { kind: "moved", claim: answer } : { kind: "unconfirmed" };
  if (response.status === 404) return { kind: "not-available" };
  if (response.status === 409) return { kind: "stage-changed" };
  // Only these are clear refusals. Any other answer says nothing about whether the move was made.
  if (![400, 403, 422].includes(response.status)) return { kind: "unconfirmed" };
  return { kind: "refused", message: readApiError(answer)?.message ?? "The move was not accepted." };
}

/** The message after a move, if any. */
export function stageMessage(result: StageResult | undefined): string | undefined {
  if (result === undefined || result.kind === "moved") return undefined;
  if (result.kind === "stage-changed") return STAGE_CHANGED;
  if (result.kind === "refused") return result.message;
  if (result.kind === "not-available") return STAGES_NOT_AVAILABLE;
  if (result.kind === "signed-out") return "Sign in again to move the stage.";
  return STAGE_UNCONFIRMED;
}

/**
 * What is left of a result once the claim was loaded again. A passing failure no longer holds after a load that started
 * after the answer; one that started before it says nothing about it. That someone moved the claim first stays.
 */
export function stageResultAfterLoad(result: StageResult | undefined, loadedAt: number, attemptAt: number): StageResult | undefined {
  if (result?.kind === "stage-changed") return result;
  return loadedAt >= attemptAt ? undefined : result;
}
