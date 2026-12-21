import { useEffect, useState } from "react";
import { Button } from "./components/button";
import { Field, Label } from "./components/fieldset";
import { Subheading } from "./components/heading";
import { Select } from "./components/select";
import { Text } from "./components/text";
import type { Claim, Outcome } from "./claims";
import { assignClaim, loadOwners, type Owner, OWNER_CHANGED, OWNER_UNCONFIRMED, type OwnerResult, OWNERS_NOT_AVAILABLE, takeClaim } from "./owners";

export const OWNERS_FAILED = "The list of owners cannot be loaded right now.";
export const RELOADING_CLAIM = "Someone changed this claim first. Loading it as it is now…";
export const LOADING_CLAIM = "Loading the claim…";

/**
 * Why the claim is being loaded again while every change waits: someone changed it first (a 409), or a change went
 * through while something newer was loading, so its answer was not shown.
 */
export type Reloading = "after-conflict" | "after-change";

/** The words while the claim is loaded again: only a real conflict says someone came first. */
export const reloadingMessage = (reloading: Reloading) => (reloading === "after-conflict" ? RELOADING_CLAIM : LOADING_CLAIM);

/**
 * A manager's choice of owner, tied to the owner they saw when they made it. The request names that owner, so a
 * choice made on an older page can never pass as one made on the newest.
 */
export type OwnerDraft = { seenOwnerId: number | null; chosen: number | null };

/** The draft for the claim shown: kept while its owner is the one seen, else started again from the owner shown now. */
export function followDraft(draft: OwnerDraft, ownerId: number | null): OwnerDraft {
  return draft.seenOwnerId === ownerId ? draft : { seenOwnerId: ownerId, chosen: ownerId };
}

/**
 * The draft once the list of possible owners was loaded again: a chosen person who is no longer in it goes back to the
 * owner that was seen, so nothing that cannot be saved stays chosen.
 */
export function draftAfterOwners(draft: OwnerDraft, owners: readonly Owner[]): OwnerDraft {
  const { chosen, seenOwnerId } = draft;
  if (chosen === null || chosen === seenOwnerId || owners.some((owner) => owner.id === chosen)) return draft;
  return { ...draft, chosen: seenOwnerId };
}

/**
 * Whether the claim is still being loaded again after someone changed the owner first, answered at generation
 * `waitingFor`: true until a claim that started loading after that answer is shown. Until then every change stays locked.
 */
export const sectionsReloading = (waitingFor: number | undefined, loadedAt: number) => waitingFor !== undefined && loadedAt <= waitingFor;

/**
 * What a section does once its change was answered. After someone changed the claim first, every change stays locked
 * from the answer's generation until the claim loaded again arrives, so no new attempt can make that load stale.
 */
export function settleAnswer(conflict: boolean, answered: Answered, handlers: { onBusy: (busy: boolean) => void; onConflict?: ((answeredAt: number) => void) | undefined; onReload: () => void }) {
  handlers.onBusy(false);
  if (!conflict) return;
  handlers.onConflict?.(answered.at);
  handlers.onReload();
}

/**
 * The words for one possible owner. Two people of the same name are told apart by their role and id, never by their
 * email address.
 */
export function ownerLabel(owner: Owner, choices: readonly Owner[]): string {
  if (!choices.some((other) => other.id !== owner.id && other.name === owner.name)) return owner.name;
  return owner.role === "" ? `${owner.name} (#${owner.id})` : `${owner.name} (${owner.role}, #${owner.id})`;
}

/** The select's value for an owner, or for nobody. */
export const optionValue = (ownerId: number | null) => (ownerId === null ? "" : String(ownerId));

/** The owner a value of the select stands for. */
export function ownerFromOption(value: string): number | null {
  const id = Number(value);
  return value === "" || !Number.isInteger(id) || id < 1 ? null : id;
}

/** The message after a change of owner, if any. */
export function ownerMessage(result: OwnerResult | undefined): string | undefined {
  if (result === undefined || result.kind === "assigned") return undefined;
  if (result.kind === "owner-changed") return OWNER_CHANGED;
  if (result.kind === "refused" || result.kind === "unknown-owner") return result.message;
  if (result.kind === "not-available") return OWNERS_NOT_AVAILABLE;
  if (result.kind === "signed-out") return "Sign in again to change the owner.";
  return OWNER_UNCONFIRMED;
}

/**
 * What is left of a result once the claim was loaded again. A passing failure no longer holds after a load that started
 * after the answer; one that started before it says nothing about it. That someone changed the owner first stays.
 */
export function ownerResultAfterLoad(result: OwnerResult | undefined, loadedAt: number, attemptAt: number): OwnerResult | undefined {
  if (result?.kind === "owner-changed") return result;
  return loadedAt >= attemptAt ? undefined : result;
}

/** After these, the controls stay away until the page is loaded anew. */
const ENDS = new Set<OwnerResult["kind"]>(["not-available", "signed-out"]);

export type OwnerAreaProps = {
  claim: Claim;
  canOwn: boolean;
  canAssign: boolean;
  /** The people a manager may choose from, asked for only with `canAssign`. */
  owners: Outcome<Owner[]> | "loading" | undefined;
  draft: OwnerDraft;
  /** This section is sending. */
  sending: boolean;
  /** Something on the page is sending, this section or another, so nothing else may start. */
  busy: boolean;
  /** The claim is being loaded again, and why. */
  reloading?: Reloading | undefined;
  result: OwnerResult | undefined;
  onTake: () => void;
  onChoose: (ownerId: number | null) => void;
  onSave: () => void;
};

/** The owner of a claim: take it, or choose someone, and what came of it. Without state, so a test can draw it. */
export function OwnerArea({ claim, canOwn, canAssign, owners, draft, sending, busy, reloading, result, onTake, onChoose, onSave }: OwnerAreaProps) {
  // An older API names no owner, so nothing about owners shows.
  if (claim.ownerId === undefined) return null;
  const ended = result !== undefined && ENDS.has(result.kind);
  const offersTake = canOwn && claim.ownerId === null && !ended;
  const offersChoice = canAssign && !ended;
  // That someone came first is said once the claim as it is now arrived, never next to the one that is out of date.
  const message = reloading !== undefined && result?.kind === "owner-changed" ? undefined : ownerMessage(result);
  if (!offersTake && !offersChoice && message === undefined) return null;
  const list = owners !== undefined && owners !== "loading" && owners.kind === "loaded" ? owners.value : undefined;
  // The current owner stays a choice even when they are no longer in the list, such as after a change of role.
  const choices = list !== undefined && claim.ownerId !== null && !list.some((owner) => owner.id === claim.ownerId) ? [...list, { id: claim.ownerId, name: claim.owner ?? `Person ${claim.ownerId}`, role: "" }] : list;
  return (
    <section className="mt-10">
      <Subheading>Owner</Subheading>
      {offersTake && (
        <div className="mt-6">
          <Button disabled={busy} onClick={onTake}>
            {sending ? "Taking…" : "Take this claim"}
          </Button>
        </div>
      )}
      {offersChoice && owners === "loading" && <Text className="mt-4">Loading…</Text>}
      {offersChoice && owners !== undefined && owners !== "loading" && owners.kind !== "loaded" && <Text className="mt-4">{OWNERS_FAILED}</Text>}
      {offersChoice && choices !== undefined && (
        <div className="mt-6 flex max-w-xl items-end gap-4">
          <Field className="flex-1" disabled={busy}>
            <Label>Owner</Label>
            <Select name="owner" value={optionValue(draft.chosen)} onChange={(event) => onChoose(ownerFromOption(event.target.value))}>
              <option value="">Unassigned</option>
              {choices.map((owner) => (
                <option key={owner.id} value={optionValue(owner.id)}>
                  {ownerLabel(owner, choices)}
                </option>
              ))}
            </Select>
          </Field>
          <Button disabled={busy || draft.chosen === draft.seenOwnerId} onClick={onSave}>
            {sending ? "Saving…" : "Save owner"}
          </Button>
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

/** What the page gives back for an answer: whether nothing changed the screen since the attempt, and the new generation. */
export type Answered = { at: number; current: boolean };

export type OwnerSectionProps = {
  organisationId: number;
  claim: Claim;
  /** The load generation at which the claim shown started loading. */
  loadedAt: number;
  canOwn: boolean;
  canAssign: boolean;
  /** The signed-in person's id, which a take must come back with. */
  personId: number | null | undefined;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  /** An attempt starts: every load on its way is stale. Gives the attempt's generation. */
  onAttempt: () => number;
  /** Its answer came, whatever it is. */
  onAnswered: (attemptAt: number) => Answered;
  /** The API confirmed a change and gave back the claim. */
  onChanged: (claim: Claim, answered: Answered) => void;
  /** Someone changed the owner first: load the claim again. */
  onReload: () => void;
  /** The claim is being loaded again, and why; every change waits for it. */
  reloading?: Reloading | undefined;
  /** Someone changed the claim first, answered at this generation: hold every change until a later load arrives. */
  onConflict?: ((answeredAt: number) => void) | undefined;
};

/** Takes a claim, or gives it to someone, and shows what came of it. */
export function OwnerSection({ organisationId, claim, loadedAt, canOwn, canAssign, personId, busy, onBusy, onAttempt, onAnswered, onChanged, onReload, reloading, onConflict }: OwnerSectionProps) {
  // Kept with the organisation it belongs to, so a list of another never shows.
  const [loadedOwners, setLoadedOwners] = useState<{ organisationId: number; outcome: Outcome<Owner[]> }>();
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<OwnerResult>();
  const [attemptAt, setAttemptAt] = useState(0);
  const [loaded, setLoaded] = useState(claim);
  const [draft, setDraft] = useState<OwnerDraft>(() => ({ seenOwnerId: claim.ownerId ?? null, chosen: claim.ownerId ?? null }));
  // Counts the times the list of possible owners is asked for again, as after a choice that may not own claims.
  const [ownerLoads, setOwnerLoads] = useState(0);
  const ownerId = claim.ownerId ?? null;
  // Followed during the render, as the decision follows a fresh claim, so a stale choice is never shown or sent.
  const followed = followDraft(draft, ownerId);
  if (followed !== draft) setDraft(followed);
  if (loaded !== claim) {
    setLoaded(claim);
    setResult(ownerResultAfterLoad(result, loadedAt, attemptAt));
  }

  const wantsOwners = canAssign && claim.ownerId !== undefined;
  const owners = loadedOwners?.organisationId === organisationId ? loadedOwners.outcome : "loading";
  useEffect(() => {
    if (!wantsOwners) return;
    const controller = new AbortController();
    void loadOwners(organisationId, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      setLoadedOwners({ organisationId, outcome });
      if (outcome.kind === "loaded") setDraft((current) => draftAfterOwners(current, outcome.value));
    });
    return () => controller.abort();
  }, [organisationId, wantsOwners, ownerLoads]);

  const send = (change: () => Promise<OwnerResult>) => {
    if (busy) return;
    const at = onAttempt();
    setAttemptAt(at);
    setSending(true);
    setResult(undefined);
    onBusy(true);
    void change().then((answer) => {
      const answered = onAnswered(at);
      setAttemptAt(answered.at);
      setSending(false);
      setResult(answer);
      settleAnswer(answer.kind === "owner-changed", answered, { onBusy, onConflict, onReload });
      if (answer.kind === "assigned") onChanged(answer.claim, answered);
      if (answer.kind === "unknown-owner") setOwnerLoads((count) => count + 1);
    });
  };

  return (
    <OwnerArea
      claim={claim}
      canOwn={canOwn}
      canAssign={canAssign}
      owners={wantsOwners ? owners : undefined}
      draft={followed}
      sending={sending}
      busy={busy}
      reloading={reloading}
      result={result}
      onTake={() => send(() => takeClaim(organisationId, claim.id, personId))}
      onChoose={(chosen) => setDraft({ ...followed, chosen })}
      onSave={() => {
        const { chosen, seenOwnerId } = followed;
        send(() => assignClaim(organisationId, claim.id, chosen, seenOwnerId));
      }}
    />
  );
}
