import { useState } from "react";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { Subheading } from "./components/heading";
import { Text } from "./components/text";
import type { Claim } from "./claims";
import { type Answered, type Reloading, reloadingMessage, settleAnswer } from "./owner-section";
import { isStage, moveStage, movesFor, type Stage, stageColor, stageLabel, stageMessage, type StageMove, type StageResult, stageResultAfterLoad } from "./stages";

/** After these, the buttons stay away until the page is loaded anew. */
const ENDS = new Set<StageResult["kind"]>(["not-available", "signed-out"]);

export type StageAreaProps = {
  claim: Claim;
  /** The moves the person may make from the claim's stage now. */
  moves: readonly StageMove[];
  /** The stage a move on its way goes to. */
  sending: Stage | undefined;
  /** Something on the page is sending or loading again, so nothing may start. */
  busy: boolean;
  /** The claim is being loaded again, and why. */
  reloading?: Reloading | undefined;
  result: StageResult | undefined;
  onMove: (to: Stage) => void;
};

/** The stage of a claim, a button for each move, and what came of the last one. Without state, so a test can draw it. */
export function StageArea({ claim, moves, sending, busy, reloading, result, onMove }: StageAreaProps) {
  // An older API names no stage, so nothing about stages shows.
  if (claim.stage === undefined) return null;
  const ended = result !== undefined && ENDS.has(result.kind);
  const offered = ended ? [] : moves;
  // That someone came first is said once the claim as it is now arrived, never next to the one that is out of date.
  const waiting = reloading !== undefined && result?.kind === "stage-changed";
  const message = waiting ? undefined : stageMessage(result);
  if (offered.length === 0 && message === undefined && !waiting) return null;
  return (
    <section className="mt-10">
      <Subheading>Stage</Subheading>
      <div className="mt-4">
        <Badge color={stageColor(claim.stage)}>{stageLabel(claim.stage)}</Badge>
      </div>
      {offered.length > 0 && (
        <div className="mt-6 flex flex-wrap gap-4">
          {offered.map((move) => (
            <Button key={move.to} outline disabled={busy} onClick={() => onMove(move.to)}>
              {sending === move.to ? "Moving…" : `Move to ${stageLabel(move.to)}`}
            </Button>
          ))}
        </div>
      )}
      {message && (
        <Text role="alert" className="mt-4">
          {message}
        </Text>
      )}
      {reloading && <Text className="mt-4">{reloadingMessage(reloading)}</Text>}
    </section>
  );
}

export type StageSectionProps = {
  organisationId: number;
  claim: Claim;
  /** The load generation at which the claim shown started loading. */
  loadedAt: number;
  /** Whether the role may move a stage before the decision, and after it. */
  canStage: boolean;
  canClose: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  /** An attempt starts: every load on its way is stale. Gives the attempt's generation. */
  onAttempt: () => number;
  /** Its answer came, whatever it is. */
  onAnswered: (attemptAt: number) => Answered;
  /** The API confirmed a move and gave back the claim. */
  onChanged: (claim: Claim, answered: Answered) => void;
  /** Someone moved the claim first: load it again. */
  onReload: () => void;
  /** The claim is being loaded again, and why; every change waits for it. */
  reloading?: Reloading | undefined;
  /** Someone changed the claim first, answered at this generation: hold every change until a later load arrives. */
  onConflict?: ((answeredAt: number) => void) | undefined;
};

/** Moves a claim to another stage, one change at a time with the other sections, and shows what came of it. */
export function StageSection({ organisationId, claim, loadedAt, canStage, canClose, busy, onBusy, onAttempt, onAnswered, onChanged, onReload, reloading, onConflict }: StageSectionProps) {
  const [sending, setSending] = useState<Stage>();
  const [result, setResult] = useState<StageResult>();
  const [attemptAt, setAttemptAt] = useState(0);
  const [loaded, setLoaded] = useState(claim);
  // Followed during the render, as the other sections follow a fresh claim.
  if (loaded !== claim) {
    setLoaded(claim);
    setResult(stageResultAfterLoad(result, loadedAt, attemptAt));
  }

  const moves = movesFor(claim, (permission) => (permission === "claims.close" ? canClose : canStage));

  const onMove = (to: Stage) => {
    const from = claim.stage;
    if (busy || !isStage(from)) return;
    const at = onAttempt();
    setAttemptAt(at);
    setSending(to);
    setResult(undefined);
    onBusy(true);
    void moveStage(organisationId, claim.id, to, from).then((answer) => {
      const answered = onAnswered(at);
      setAttemptAt(answered.at);
      setSending(undefined);
      setResult(answer);
      settleAnswer(answer.kind === "stage-changed", answered, { onBusy, onConflict, onReload });
      if (answer.kind === "moved") onChanged(answer.claim, answered);
    });
  };

  return <StageArea claim={claim} moves={moves} sending={sending} busy={busy} reloading={reloading} result={result} onMove={onMove} />;
}
