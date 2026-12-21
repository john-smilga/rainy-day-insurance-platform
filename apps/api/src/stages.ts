// The stage of a claim: where it is in its handling, apart from its decision status. The organisation comes from the
// address, the person and their role from the session, and the statement itself checks the stage the person saw and the
// status a move needs. The database refuses any other move, whoever writes it, and moves a claim to decided itself.

import { z } from "zod";
import type { Answer, Claim, ClaimParts } from "./claims.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import { checkOrganisation, readId } from "./organisations.js";
import { can, type Permission, rolesWith } from "./roles.js";

export const STAGES = ["filed", "gathering_evidence", "in_review", "decided", "paying", "closed"] as const;
export type Stage = (typeof STAGES)[number];

/** The words of each stage. */
export const STAGE_LABELS: Record<Stage, string> = {
  filed: "Filed",
  gathering_evidence: "Gathering evidence",
  in_review: "In review",
  decided: "Decided",
  paying: "Paying",
  closed: "Closed",
};

/**
 * A move people may make: from one stage to another, only while the claim has this status when one is named, and only
 * for a role with the permission.
 */
export type StageMove = {
  from: Stage;
  to: Stage;
  status: "approved" | "rejected" | null;
  permission: Extract<Permission, "claims.stage" | "claims.close">;
};

/**
 * Every move people may make. Nobody moves a claim to decided: only a decision does. A closed claim stays closed. The
 * trigger of 0012_claim_stages.sql holds the same list, in the same order, which a test compares.
 */
export const STAGE_MOVES: readonly StageMove[] = [
  { from: "filed", to: "gathering_evidence", status: null, permission: "claims.stage" },
  { from: "filed", to: "in_review", status: null, permission: "claims.stage" },
  { from: "gathering_evidence", to: "in_review", status: null, permission: "claims.stage" },
  { from: "in_review", to: "gathering_evidence", status: null, permission: "claims.stage" },
  { from: "decided", to: "paying", status: "approved", permission: "claims.close" },
  { from: "decided", to: "closed", status: "rejected", permission: "claims.close" },
  { from: "paying", to: "closed", status: null, permission: "claims.close" },
];

/** The move from one stage to another, or nothing when people may not make it. */
export const moveFor = (from: Stage, to: Stage): StageMove | undefined => STAGE_MOVES.find((move) => move.from === from && move.to === to);

const MESSAGES = {
  stage: "Choose one of the stages.",
  currentStage: "Reload the claim and try again.",
} as const;

// Strict, so a field of another name is refused rather than dropped without a word. Both are needed: where to, and the
// stage the person saw.
const moveBody = z.strictObject({ stage: z.enum(STAGES), currentStage: z.enum(STAGES) });

const badInput = (field?: keyof typeof MESSAGES, message?: string): ErrorAnswer =>
  apiError("bad_request", field === undefined ? {} : { field, message: message ?? MESSAGES[field] });

/** The body of a move, checked: where to, and from the stage the person saw. */
export function readStageMove(body: unknown): { ok: true; from: Stage; to: Stage } | { ok: false; answer: ErrorAnswer } {
  const parsed = moveBody.safeParse(body);
  if (!parsed.success) {
    const unknownField = parsed.error.issues.some((issue) => issue.code === "unrecognized_keys");
    const [name] = parsed.error.issues[0]?.path ?? [];
    const field = name === "stage" || name === "currentStage" ? name : undefined;
    return { ok: false, answer: badInput(unknownField ? undefined : field) };
  }
  const { stage, currentStage } = parsed.data;
  if (stage === currentStage) return { ok: false, answer: badInput("stage", "The claim is already at this stage.") };
  return { ok: true, from: currentStage, to: stage };
}

/**
 * Moves a claim of the organisation to another stage, while its stage is still the one the signed-in person saw. The
 * body and the move are checked before the store; the move is made first, and only when it changed nothing are the
 * reasons looked up, in this order: no such claim, another stage, a status that does not fit the move, and a person
 * removed or without the permission a moment ago.
 */
export async function answerStageMove(email: string, organisationId: unknown, claimId: unknown, body: unknown, { find, store }: ClaimParts): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.stage");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readStageMove(body);
  if (!read.ok) return read.answer;
  const move = moveFor(read.from, read.to);
  if (move === undefined) return apiError("stage_not_allowed");
  if (!can(checked.role, move.permission)) return apiError("not_permitted");
  const moved = await store.moveStage(checked.id, id, move, email, rolesWith(move.permission), { kind: "person", personId: checked.personId });
  if (moved !== undefined) return { status: 200, body: moved };
  const claim = await store.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (claim.stage !== move.from) return apiError("stage_changed");
  if (move.status !== null && claim.status !== move.status) return apiError("stage_not_allowed");
  // The claim is as expected, so the person's membership and role are read again: someone removed or without the
  // permission a moment ago never sees the claim.
  const again = await checkOrganisation(email, organisationId, find, move.permission);
  if (!again.ok) return again.answer;
  // Still allowed, so the claim moved away and back while this move waited.
  return apiError("stage_changed");
}
