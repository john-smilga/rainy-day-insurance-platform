import cookieParser from "cookie-parser";
import express, { type Express, type RequestHandler, type Response } from "express";
import { answerAssignment, answerOwnerList, answerTaking } from "./assignments.js";
import { type AuthRoutes, noStore } from "./auth/routes.js";
import { answerDetailsChange } from "./claim-details.js";
import { type Answer, answerClaim, answerClaimList, answerDecision, answerFiling, answerIncidentFiling, type ClaimStore } from "./claims.js";
import { answerTemplateAdding, answerTemplateChange, answerTemplateList } from "./condition-library.js";
import type { TemplateStore } from "./condition-library-store.js";
import type { ConditionStore } from "./condition-store.js";
import { answerConditionAdding, answerConditionChange, answerConditionList, answerConditionMove, answerLinking, answerUnlinking } from "./conditions.js";
import { type CheckDatabase, errorCode, logError } from "./database.js";
import {
  answerDocumentList,
  answerUpload,
  type DocumentStore,
  logDocumentFailure,
  type OpenedDocument,
  openDocument,
  streamFile,
  type UploadGate,
} from "./documents/documents.js";
import type { FileStore } from "./documents/file-store.js";
import { readUpload } from "./documents/upload.js";
import type { EnvironmentName } from "./environment-name.js";
import { apiError, type ErrorAnswer, sendError } from "./errors.js";
import { answerHistory, type HistoryStore } from "./history.js";
import { HISTORY_FILE_TIME_LIMIT_MS, type HistoryFile, prepareHistoryFile } from "./history-file.js";
import { log } from "./log.js";
import { answerNoteAdding, answerNotes, type NoteStore } from "./notes.js";
import { answerOrganisationOverview, type FindOrganisation } from "./organisations.js";
import type { LoadOrganisationOverview, LoadOverview } from "./overview.js";
import { answerError, requestLog } from "./request-log.js";
import { answerStageMove } from "./stages.js";
import { answerTasks, type TaskStore } from "./tasks.js";

interface AppParts {
  checkDatabase: CheckDatabase;
  loadOverview: LoadOverview;
  environmentName?: EnvironmentName | undefined;
  /** Without it, every /api/v1/auth and /api/v1/organisations address answers 404 and the web app shows no sign-in. */
  auth?: AuthRoutes | undefined;
  /** Which organisation a signed-in person belongs to, and what it holds. Needed with `auth`. */
  organisations?: { find: FindOrganisation; loadOverview: LoadOrganisationOverview } | undefined;
  /** The claims of the organisations. Needed with `auth` and `organisations`. */
  claims?: ClaimStore | undefined;
  /** The documents on the claims. Needed with `auth`, `organisations` and `claims`. Without `files`, nothing opens. */
  documents?: { store: DocumentStore; files: FileStore | undefined; gate: UploadGate } | undefined;
  /** The history of each claim, as the audit log keeps it. Needed with `auth`, `organisations` and `claims`. */
  history?: HistoryStore | undefined;
  /** The conditions of each claim. Needed with `auth`, `organisations` and `claims`. */
  conditions?: ConditionStore | undefined;
  /** The library of standard conditions of each organisation. Needed with `auth` and `organisations`. */
  templates?: TemplateStore | undefined;
  /** The tasks of each person, worked out from the claims and conditions. Needed with `auth`, `organisations` and `claims`. */
  tasks?: TaskStore | undefined;
  /** The staff notes of each claim. Needed with `auth`, `organisations` and `claims`. */
  notes?: NoteStore | undefined;
}

/**
 * Lets through a JSON body or none at all. Any other body, such as a form, would otherwise be read as no body, so a
 * decision would be made without the note that was sent.
 */
export const jsonOrNoBody: RequestHandler = (req, res, next) => {
  const length = Number(req.headers["content-length"] ?? 0);
  const hasBody = req.headers["transfer-encoding"] !== undefined || length > 0;
  if (hasBody && !req.is("application/json")) return sendError(res, "unsupported_body");
  next();
};

/**
 * Refuses any body, after `jsonOrNoBody` let only JSON through, so a request that takes none, such as a removal, never
 * goes ahead on a request that meant something else.
 */
export const noBody: RequestHandler = (req, res, next) => {
  const length = Number(req.headers["content-length"] ?? 0);
  if (req.headers["transfer-encoding"] !== undefined || length > 0) return sendError(res, "bad_request", { message: "This request takes no body." });
  next();
};

/** Sends what an answer function gave, or 503 when the database, or what `logFailure` names, could not be asked. */
async function sendAnswer(res: Response, produce: () => Promise<Answer<unknown> | ErrorAnswer>, logFailure: (error: unknown) => void = logError): Promise<void> {
  try {
    const { status, body } = await produce();
    res.status(status).json(body);
  } catch (error) {
    logFailure(error);
    sendError(res, "unavailable");
  }
}

/** Streams a document's file, or sends the error. A failure after the first bytes can only end the connection. */
async function sendDocument(res: Response, produce: () => Promise<OpenedDocument | ErrorAnswer>): Promise<void> {
  let opened: OpenedDocument | ErrorAnswer;
  try {
    opened = await produce();
  } catch (error) {
    logDocumentFailure(error);
    return sendError(res, "unavailable");
  }
  if (!("headers" in opened)) return void res.status(opened.status).json(opened.body);
  res.status(opened.status).set(opened.headers);
  await streamFile(opened.body, res);
}

/** The parts of an answer that sending a history file uses, so a test can give its own. */
export interface FileAnswer {
  readonly destroyed: boolean;
  status(code: number): { json(body: unknown): unknown; set(headers: Record<string, string>): unknown };
  write(chunk: string): boolean;
  end(): unknown;
  destroy(): unknown;
  once(event: "drain" | "close", listener: () => void): unknown;
  off(event: "drain" | "close", listener: () => void): unknown;
}

/** Settles on the first of: the answer can take more, the answer was closed, or the send was stopped. */
function writable(res: FileAnswer, stopped: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      stopped.removeEventListener("abort", done);
      resolve();
    };
    res.once("drain", done);
    res.once("close", done);
    stopped.addEventListener("abort", done, { once: true });
  });
}

const STOPPED = Symbol("stopped");

/**
 * The result of `work`, or `STOPPED` once the signal aborts, whichever comes first. The listener lives only as long as
 * this one read, so many reads never pile up handlers on the signal.
 */
export function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T | typeof STOPPED> {
  if (signal.aborted) {
    void work.catch(() => undefined);
    return Promise.resolve(STOPPED);
  }
  return new Promise((resolve, reject) => {
    const stopped = () => resolve(STOPPED);
    signal.addEventListener("abort", stopped, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", stopped);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stopped);
        reject(error);
      },
    );
  });
}

/**
 * Sends a history file batch by batch, or the error as JSON. The time limit counts from before the first read, and a
 * visitor who leaves, even before the first byte, aborts the signal `produce` reads with, so no further query starts.
 * Until the first byte, a failure or the time limit answers 503; after it, either can only end the connection, so the
 * browser sees a failed download, never a short file. A failed read is a database error; a failed write and a visitor
 * who left are logged apart from it.
 */
export async function sendHistoryFile(
  res: FileAnswer,
  produce: (signal: AbortSignal) => Promise<HistoryFile | ErrorAnswer>,
  limitMs = HISTORY_FILE_TIME_LIMIT_MS,
): Promise<void> {
  // Aborted by the time limit, or by the visitor leaving.
  const stop = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    log.error({ event: "history_download_timeout" }, "history download took too long");
    stop.abort();
  }, limitMs);
  const onClose = () => stop.abort();
  res.once("close", onClose);
  const left = () => log.info({ event: "history_download_aborted" }, "history download ended by the visitor");
  try {
    const produced = produce(stop.signal);
    let file: HistoryFile | ErrorAnswer | typeof STOPPED;
    try {
      file = await untilStopped(produced, stop.signal);
    } catch (error) {
      logError(error);
      return void res.status(503).json(apiError("unavailable").body);
    }
    if (file === STOPPED) {
      // A file made after the time limit or after the visitor left is dropped, and reads nothing more.
      void produced.then((late) => ("rest" in late ? late.rest.return(undefined) : undefined)).catch(() => undefined);
      if (!timedOut) return left();
      return void res.status(503).json(apiError("unavailable").body);
    }
    if (!("rest" in file)) return void res.status(file.status).json(file.body);
    const chunks = file.rest;
    if (res.destroyed) {
      void chunks.return(undefined).catch(() => undefined);
      return left();
    }
    res.status(200).set(file.headers);
    let chunk: string | undefined = file.head;
    while (chunk !== undefined && !stop.signal.aborted) {
      try {
        if (!res.write(chunk)) await writable(res, stop.signal);
      } catch (error) {
        log.error({ event: "history_download_failed", code: errorCode(error) }, "history download could not be written");
        return void res.destroy();
      }
      if (stop.signal.aborted) break;
      let next: IteratorResult<string, void> | typeof STOPPED;
      try {
        next = await untilStopped(chunks.next(), stop.signal);
      } catch (error) {
        logError(error);
        return void res.destroy();
      }
      chunk = next === STOPPED || next.done === true ? undefined : next.value;
    }
    if (stop.signal.aborted) {
      void chunks.return(undefined).catch(() => undefined);
      if (timedOut) return void res.destroy();
      return left();
    }
    res.end();
  } finally {
    clearTimeout(timer);
    res.off("close", onClose);
  }
}

export function createApp({ checkDatabase, loadOverview, environmentName, auth, organisations, claims, documents, history, conditions, templates, tasks, notes }: AppParts): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(requestLog);

  if (environmentName) {
    app.use((_req, res, next) => {
      res.set("X-Environment", environmentName);
      next();
    });
  }

  // Used by Docker, the load balancer and ECS to decide if this container is alive. It says nothing about
  // the database, because a new container would not bring that back.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "api", uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get("/api/health/database", async (_req, res) => {
    const reachable = await checkDatabase();
    res
      .status(reachable ? 200 : 503)
      .set("Cache-Control", "no-store")
      .json({ status: reachable ? "ok" : "unavailable" });
  });

  app.get("/api/overview", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      res.json(await loadOverview());
    } catch (error) {
      logError(error);
      res.status(503).json({ status: "unavailable" });
    }
  });

  // Only these routes read cookies, so the health checks and the overview never depend on the sign-in.
  if (auth) {
    app.use("/api/v1/auth", noStore, cookieParser());
    app.post("/api/v1/auth/sign-in", express.json({ limit: "2kb" }), auth.signIn);
    app.get("/api/v1/auth/me", auth.me);
    app.post("/api/v1/auth/refresh", auth.requireCsrf, auth.refresh);
    app.post("/api/v1/auth/sign-out", auth.requireCsrf, auth.signOut);
  }

  // The organisation comes only from the address, and must be the signed-in person's own. Each answer function names the
  // permission its route needs, and the person's role must have it.
  if (auth && organisations) {
    app.use("/api/v1/organisations", noStore, cookieParser());
    app.get(
      "/api/v1/organisations/:organisationId/overview",
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerOrganisationOverview(user.email, req.params.organisationId, organisations.find, organisations.loadOverview)),
      ),
    );
  }

  if (auth && organisations && claims) {
    const parts = { find: organisations.find, store: claims };
    app.get(
      "/api/v1/organisations/:organisationId/claims",
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerClaimList(user.email, req.params.organisationId, req.query, parts))),
    );
    app.get(
      "/api/v1/organisations/:organisationId/claims/:claimId",
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerClaim(user.email, req.params.organisationId, req.params.claimId, parts))),
    );
    app.post(
      "/api/v1/organisations/:organisationId/claims",
      auth.requireCsrf,
      express.json({ limit: "16kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerFiling(user.email, req.params.organisationId, req.body, parts))),
    );
    // Filings with their incident facts, kept apart from the address above, so an older API never takes them and drops
    // the facts: it answers 404 instead.
    app.post(
      "/api/v1/organisations/:organisationId/claim-filings",
      auth.requireCsrf,
      express.json({ limit: "16kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerIncidentFiling(user.email, req.params.organisationId, req.body, parts))),
    );
    // An edit changes only the incident facts; decisions and owners keep their own actions.
    app.patch(
      "/api/v1/organisations/:organisationId/claims/:claimId",
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "4kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerDetailsChange(user.email, req.params.organisationId, req.params.claimId, req.body, parts))),
    );
    // A decision is an action of its own, never an edit of the status.
    for (const [action, status] of [
      ["approve", "approved"],
      ["reject", "rejected"],
    ] as const) {
      app.post(
        `/api/v1/organisations/:organisationId/claims/:claimId/${action}`,
        auth.requireCsrf,
        jsonOrNoBody,
        express.json({ limit: "16kb" }),
        auth.withPerson((req, res, user) =>
          sendAnswer(res, () => answerDecision(user.email, req.params.organisationId, req.params.claimId, status, req.body, parts)),
        ),
      );
    }
    app.get(
      "/api/v1/organisations/:organisationId/claim-owners",
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerOwnerList(user.email, req.params.organisationId, parts))),
    );
    // A change of owner is an action of its own, never an edit of the claim.
    app.post(
      "/api/v1/organisations/:organisationId/claims/:claimId/take",
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "2kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerTaking(user.email, req.params.organisationId, req.params.claimId, req.body, parts))),
    );
    app.post(
      "/api/v1/organisations/:organisationId/claims/:claimId/assign",
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "2kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerAssignment(user.email, req.params.organisationId, req.params.claimId, req.body, parts))),
    );
    // A move of stage is an action of its own, never an edit of the claim. A decision moves the claim to decided itself.
    app.post(
      "/api/v1/organisations/:organisationId/claims/:claimId/stage",
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "2kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerStageMove(user.email, req.params.organisationId, req.params.claimId, req.body, parts))),
    );
  }

  if (auth && organisations && claims && documents) {
    const parts = { find: organisations.find, claims, documents: documents.store, files: documents.files, gate: documents.gate };
    const documentsPath = "/api/v1/organisations/:organisationId/claims/:claimId/documents";
    app.get(
      documentsPath,
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerDocumentList(user.email, req.params.organisationId, req.params.claimId, parts), logDocumentFailure),
      ),
    );
    // The sign-in, the CSRF token and the claim are checked before a byte of the file is read.
    app.post(
      documentsPath,
      auth.requireCsrf,
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerUpload(user.email, req.params.organisationId, req.params.claimId, () => readUpload(req, res), parts), logDocumentFailure),
      ),
    );
    app.get(
      `${documentsPath}/:documentId/content`,
      auth.withPerson((req, res, user) =>
        sendDocument(res, () =>
          openDocument(user.email, req.params.organisationId, req.params.claimId, req.params.documentId, req.query.download === "1", parts),
        ),
      ),
    );
  }

  // A condition changes only through these, and its status only through an action of its own. A link of a document
  // changes only through the last two; a link moves an open condition to received in the database.
  if (auth && organisations && claims && conditions) {
    const parts = { find: organisations.find, claims, conditions, templates };
    const conditionsPath = "/api/v1/organisations/:organisationId/claims/:claimId/conditions";
    app.get(
      conditionsPath,
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerConditionList(user.email, req.params.organisationId, req.params.claimId, parts))),
    );
    app.post(
      conditionsPath,
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "8kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerConditionAdding(user.email, req.params.organisationId, req.params.claimId, req.body, parts))),
    );
    app.patch(
      `${conditionsPath}/:conditionId`,
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "8kb" }),
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerConditionChange(user.email, req.params.organisationId, req.params.claimId, req.params.conditionId, req.body, parts)),
      ),
    );
    app.post(
      `${conditionsPath}/:conditionId/status`,
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "8kb" }),
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerConditionMove(user.email, req.params.organisationId, req.params.claimId, req.params.conditionId, req.body, parts)),
      ),
    );
    app.post(
      `${conditionsPath}/:conditionId/documents`,
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "2kb" }),
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerLinking(user.email, req.params.organisationId, req.params.claimId, req.params.conditionId, req.body, parts)),
      ),
    );
    app.delete(
      `${conditionsPath}/:conditionId/documents/:linkId`,
      auth.requireCsrf,
      jsonOrNoBody,
      noBody,
      auth.withPerson((req, res, user) =>
        sendAnswer(res, () => answerUnlinking(user.email, req.params.organisationId, req.params.claimId, req.params.conditionId, req.params.linkId, parts)),
      ),
    );
  }

  // A library entry changes only through these; a condition copies one and never reads it again.
  if (auth && organisations && templates) {
    const parts = { find: organisations.find, templates };
    const templatesPath = "/api/v1/organisations/:organisationId/condition-templates";
    app.get(
      templatesPath,
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerTemplateList(user.email, req.params.organisationId, parts))),
    );
    app.post(
      templatesPath,
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "8kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerTemplateAdding(user.email, req.params.organisationId, req.body, parts))),
    );
    app.patch(
      `${templatesPath}/:templateId`,
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "8kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerTemplateChange(user.email, req.params.organisationId, req.params.templateId, req.body, parts))),
    );
  }

  // Tasks are worked out from the claims and conditions on every request; nothing is stored. Each task is done through
  // the route of its claim or condition.
  if (auth && organisations && claims && tasks) {
    const parts = { find: organisations.find, tasks };
    app.get(
      "/api/v1/organisations/:organisationId/tasks",
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerTasks(user.email, req.params.organisationId, req.query, parts))),
    );
  }

  // Notes are for staff only and come from nowhere else: no other answer reads them, and the history records them
  // without their text. No customer role may ever reach these routes. A note is only ever added; a correction is a note.
  if (auth && organisations && claims && notes) {
    const parts = { find: organisations.find, claims, notes };
    const notesPath = "/api/v1/organisations/:organisationId/claims/:claimId/notes";
    app.get(
      notesPath,
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerNotes(user.email, req.params.organisationId, req.params.claimId, req.query, parts))),
    );
    // 2,000 characters can take up to 24,000 bytes once written as JSON escapes.
    app.post(
      notesPath,
      auth.requireCsrf,
      jsonOrNoBody,
      express.json({ limit: "32kb" }),
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerNoteAdding(user.email, req.params.organisationId, req.params.claimId, req.body, parts))),
    );
  }

  // The history only reads: the triggers of the database write it.
  if (auth && organisations && claims && history) {
    const parts = { find: organisations.find, claims, history };
    app.get(
      "/api/v1/organisations/:organisationId/claims/:claimId/history",
      auth.withPerson((req, res, user) => sendAnswer(res, () => answerHistory(user.email, req.params.organisationId, req.params.claimId, req.query, parts))),
    );
    // The whole history as one CSV file. The query is ignored.
    app.get(
      "/api/v1/organisations/:organisationId/claims/:claimId/history/download",
      auth.withPerson((req, res, user) => sendHistoryFile(res, (signal) => prepareHistoryFile(user.email, req.params.organisationId, req.params.claimId, parts, { signal }))),
    );
  }

  // Every other address under /api/v1 answers in the same shape as its routes.
  app.use("/api/v1", (_req, res) => {
    res.set("Cache-Control", "no-store");
    sendError(res, "not_found");
  });

  app.get("/api/hello", (_req, res) => {
    res.json({ message: "Rainy Day Insurance Platform API" });
  });

  app.use(answerError);

  return app;
}
