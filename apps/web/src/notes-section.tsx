import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Description as FieldHint, ErrorMessage, Field, Label } from "./components/fieldset";
import { Subheading } from "./components/heading";
import { Strong, Text } from "./components/text";
import { Textarea } from "./components/textarea";
import { exactTime, relativeTime } from "./history";
import {
  addNote,
  arrivedNotes,
  charactersLeft,
  checkedNote,
  checkNoteBody,
  type ClaimNote,
  type CorrectedNote,
  correctionHeading,
  correctsLine,
  createNoteSender,
  finishOlderNotes,
  loadNotes,
  newestNoteId,
  type NoteCheck,
  noteReference,
  NOTE_UNCONFIRMED,
  noteMessage,
  type NoteResult,
  type NotesState,
  type NotesView,
  notesWanted,
  shownNotes,
  startOlderNotes,
} from "./notes";

export const NOTES_STAFF_ONLY = "Notes are for staff and never shown to the customer. They cannot be changed; add a correction instead.";
export const NOTES_NOT_AVAILABLE = "Notes are not available yet.";
export const NOTES_FAILED = "The notes cannot be loaded right now.";
export const NOTES_ROLE = "Your role cannot add notes.";
export const NOTE_CHECKING = "Checking whether the note was added…";

/** One note: who wrote it and when, its text with its new lines, and how it stands to its corrections. */
function NoteItem({ note, at, canCorrect, busy, onCorrect }: { note: ClaimNote; at: number; canCorrect: boolean; busy: boolean; onCorrect: (note: ClaimNote) => void }) {
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Text>
          <Strong>{note.author ?? "Unknown"}</Strong> · {noteReference(note.id)} ·{" "}
          <time dateTime={note.createdAt} title={exactTime(note.createdAt)}>
            {relativeTime(note.createdAt, at)}
          </time>
        </Text>
        {canCorrect && (
          <Button plain disabled={busy} onClick={() => onCorrect(note)}>
            Correct
          </Button>
        )}
      </div>
      {note.corrects !== null && <Text className="italic">{correctsLine(note.corrects)}</Text>}
      <Text className="whitespace-pre-wrap wrap-anywhere">{note.body}</Text>
      {note.corrected && <Text className="italic">Corrected by a later note</Text>}
    </li>
  );
}

export type NoteFormProps = {
  draft: string;
  target: CorrectedNote | null;
  sending: boolean;
  /** True while the notes load again to see whether an unconfirmed note arrived: nothing can be sent meanwhile. */
  checking: boolean;
  /** The error of the text, from the check before sending or from the API. */
  error: string | undefined;
  /** What came of the last send, other than an error of the text. */
  message: string | undefined;
  unconfirmed: boolean;
  onDraft: (draft: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
  onReload: () => void;
};

/** The form that adds a note, or a correction of `target`. Without state. */
export function NoteForm({ draft, target, sending, checking, error, message, unconfirmed, onDraft, onCancel, onSubmit, onReload }: NoteFormProps) {
  const left = charactersLeft(draft);
  const busy = sending || checking;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <form className="mt-4" onSubmit={submit}>
      {target !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text>
            <Strong>{correctionHeading(target)}</Strong>
          </Text>
          <Button plain disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
      <Field disabled={busy}>
        <Label>Add a note</Label>
        <FieldHint>{left >= 0 ? `${left.toLocaleString("en-US")} characters left.` : `${(-left).toLocaleString("en-US")} characters too many.`}</FieldHint>
        <Textarea name="note" rows={3} value={draft} invalid={error !== undefined} onChange={(event) => onDraft(event.target.value)} />
        {error !== undefined && <ErrorMessage>{error}</ErrorMessage>}
      </Field>
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={busy}>
          {sending ? "Adding…" : "Add note"}
        </Button>
        {unconfirmed && !checking && (
          <Button outline disabled={sending} onClick={onReload}>
            Reload notes
          </Button>
        )}
      </div>
      {(checking || message !== undefined) && (
        <Text role="alert" className="mt-4">
          {checking ? NOTE_CHECKING : message}
        </Text>
      )}
    </form>
  );
}

export type NotesAreaProps = {
  view: NotesView;
  canAdd: boolean;
  form: Omit<NoteFormProps, "onCancel">;
  onCorrect: (note: ClaimNote) => void;
  onCancel: () => void;
  onOlder: () => void;
  onRetry: () => void;
};

/** The notes of a claim, the form when the person may add one, or what stands in their place. Without state. */
export function NotesArea({ view, canAdd, form, onCorrect, onCancel, onOlder, onRetry }: NotesAreaProps) {
  if (view === "loading") return <Text className="mt-4">Loading…</Text>;
  if (view.kind === "signed-out") return <Text className="mt-4">Sign in again to see the notes.</Text>;
  if (view.kind === "not-available") return <Text className="mt-4">{NOTES_NOT_AVAILABLE}</Text>;
  if (view.kind === "failed") {
    return (
      <>
        <Text className="mt-4">{NOTES_FAILED}</Text>
        <Button outline className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      </>
    );
  }
  return (
    <>
      {canAdd ? <NoteForm {...form} onCancel={onCancel} /> : <Text className="mt-4">{NOTES_ROLE}</Text>}
      {view.notes.length === 0 ? (
        <Text className="mt-4">No notes yet.</Text>
      ) : (
        <ol className="mt-4 divide-y divide-zinc-950/5 dark:divide-white/5">
          {view.notes.map((note) => (
            <NoteItem key={note.id} note={note} at={view.at} canCorrect={canAdd} busy={form.sending || form.checking} onCorrect={onCorrect} />
          ))}
        </ol>
      )}
      {view.nextCursor !== null && (
        <Button outline className="mt-4" disabled={view.refreshing || view.more === "loading"} onClick={onOlder}>
          {view.more === "loading" ? "Loading…" : "Show older notes"}
        </Button>
      )}
      {view.more === "failed" && (
        <Text role="alert" className="mt-4">
          Older notes cannot be loaded right now.
        </Text>
      )}
    </>
  );
}

/** The error of the text after a send: a refusal of the text names it; every other result is a message of its own. */
export const textErrorOf = (result: NoteResult | undefined) => (result?.kind === "refused" && result.field === "body" ? result.message : undefined);

/** Whether the draft is still the note that was sent, with the same note corrected. */
export const draftStillSent = (draft: NoteDraftValue, sent: NoteCheck) => draft.body.trim() === sent.body && (draft.target?.id ?? null) === sent.correctsId;

/** The note being written and the note it corrects, as the claim page keeps them. */
export type NoteDraftValue = { body: string; target: CorrectedNote | null };

/**
 * The staff notes of one claim, newest first. The first page loads again each time the claim is loaded, which `loadedAt`
 * tells, and after each note confirmed here; an answer of an older load is dropped. The draft and the note it corrects
 * belong to the claim page, so they stay through every load, even while the sections are gone, and go only once the
 * note is confirmed, or found in the notes after an add that was not.
 */
export function NotesSection({
  organisationId,
  claimId,
  loadedAt,
  canAdd,
  draft,
  onDraft,
  onAdded,
}: {
  organisationId: number;
  claimId: number;
  loadedAt: number;
  canAdd: boolean;
  draft: NoteDraftValue;
  onDraft: (draft: NoteDraftValue) => void;
  onAdded: () => void;
}) {
  const key = `${organisationId} ${claimId}`;
  const [tries, setTries] = useState(0);
  const [added, setAdded] = useState(0);
  const wanted = notesWanted(loadedAt, tries, added);
  const [state, setState] = useState<NotesState>();
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string>();
  const [result, setResult] = useState<NoteResult>();
  const olderLoads = useRef<AbortController>(undefined);
  // The note an unconfirmed add sent, while the notes load again to find it. Read when a first page arrives.
  const check = useRef<NoteCheck>(undefined);
  // What the last unconfirmed add sent, kept until the person asks to check the notes.
  const pendingCheck = useRef<NoteCheck>(undefined);
  // The newest draft and handlers of the page, for a first page that arrives after the render that asked for it.
  const latest = useRef({ draft, onDraft, onAdded });
  useEffect(() => {
    latest.current = { draft, onDraft, onAdded };
  });
  // Belongs to this organisation and claim; the page keys the sections by both.
  const [sender] = useState(() => createNoteSender(({ body, correctsId }) => addNote(organisationId, claimId, body, correctsId)));

  useEffect(() => {
    sender.start();
    const controller = new AbortController();
    olderLoads.current = controller;
    return () => {
      sender.stop();
      controller.abort();
    };
  }, [sender]);

  useEffect(() => {
    const controller = new AbortController();
    void loadNotes(organisationId, claimId, null, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      setState((current) => arrivedNotes(current, key, wanted, outcome));
      const sent = check.current;
      if (sent === undefined) return;
      // Any first page that arrives after the check began shows the notes as they are now.
      check.current = undefined;
      setChecking(false);
      const found = checkedNote(outcome, sent);
      if (found === "found") {
        setResult(undefined);
        // Only the text that was sent goes; a draft changed since stays.
        if (draftStillSent(latest.current.draft, sent)) latest.current.onDraft({ body: "", target: null });
        latest.current.onAdded();
      } else if (found === "missing") {
        setResult(undefined);
      }
    });
    return () => controller.abort();
  }, [organisationId, claimId, key, wanted]);

  const onOlder = () => {
    const started = startOlderNotes(state, key, wanted);
    const signal = olderLoads.current?.signal;
    if (started === undefined || signal === undefined) return;
    setState(started.state);
    void loadNotes(organisationId, claimId, started.request.cursor, signal).then((outcome) => {
      if (!signal.aborted) setState((current) => (current === undefined ? current : finishOlderNotes(current, started.request, outcome)));
    });
  };

  const view = shownNotes(state, key, wanted);
  const busy = sending || checking;

  const onSubmit = () => {
    if (busy) return;
    const problem = checkNoteBody(draft.body);
    setCheckError(problem);
    if (problem !== undefined) return;
    const body = draft.body.trim();
    const correctsId = draft.target?.id ?? null;
    const afterId = newestNoteId(view);
    const sent = sender.send({ body, correctsId }, (answer) => {
      setSending(false);
      if (answer.kind !== "added") {
        setResult(answer);
        if (answer.kind === "unconfirmed") pendingCheck.current = { body, correctsId, afterId };
        return;
      }
      latest.current.onDraft({ body: "", target: null });
      setResult(undefined);
      setAdded((count) => count + 1);
      latest.current.onAdded();
    });
    if (sent) {
      setSending(true);
      setResult(undefined);
    }
  };
  const message = textErrorOf(result) === undefined ? noteMessage(result) : undefined;
  const form = {
    draft: draft.body,
    target: draft.target,
    sending,
    checking,
    error: checkError ?? textErrorOf(result),
    message,
    unconfirmed: message === NOTE_UNCONFIRMED,
    onDraft: (next: string) => {
      onDraft({ ...draft, body: next });
      setCheckError(undefined);
    },
    onSubmit,
    // Loads the first page again to see whether the note arrived; nothing is sent again by itself, and nothing can be
    // sent until the page is there.
    onReload: () => {
      if (busy) return;
      check.current = pendingCheck.current ?? { body: draft.body.trim(), correctsId: draft.target?.id ?? null, afterId: newestNoteId(view) };
      pendingCheck.current = undefined;
      setChecking(true);
      setTries((count) => count + 1);
    },
  };

  return (
    <section className="mt-10">
      <Subheading>Notes</Subheading>
      <Text className="mt-2">{NOTES_STAFF_ONLY}</Text>
      <NotesArea
        view={view}
        canAdd={canAdd}
        form={form}
        onCorrect={(note) => {
          if (!busy) onDraft({ ...draft, target: { id: note.id, author: note.author, createdAt: note.createdAt } });
        }}
        onCancel={() => {
          if (!busy) onDraft({ ...draft, target: null });
        }}
        onOlder={onOlder}
        onRetry={() => setTries((count) => count + 1)}
      />
    </section>
  );
}
