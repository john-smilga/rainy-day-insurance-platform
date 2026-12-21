import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { Request, Response } from "express";
import { describe, expect, it } from "vitest";
import type { Claim } from "../claims.js";
import { answerUpload, createUploadGate, type DocumentParts } from "./documents.js";
import { readUpload } from "./upload.js";

const BOUNDARY = "made-up-boundary";

/** A multipart request with the start of a file, whose client may go away. */
function partialRequest(): { req: Request; res: Response } {
  const message = new IncomingMessage(new Socket());
  message.headers = { "content-type": `multipart/form-data; boundary=${BOUNDARY}`, "content-length": "100000" };
  message.method = "POST";
  message.push(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="made-up.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7 made up`);
  // Express adds its own fields to these objects; the reading needs only what Node gives.
  return { req: message as Request, res: new ServerResponse(message) as Response };
}

const parts = (gate = createUploadGate()): DocumentParts => ({
  find: async () => ({ id: 1, name: "Umbrella & Sons", role: "handler", personId: 3 }),
  claims: {
    list: async () => [],
    find: async () => ({ id: 4 }) as Claim,
    file: async () => undefined,
    decide: async () => undefined,
    owners: async () => [],
    findOwner: async () => undefined,
    take: async () => undefined,
    assign: async () => undefined,
    editDetails: async () => undefined,
    moveStage: async () => undefined,
  },
  documents: { list: async () => [], find: async () => undefined, add: async () => undefined },
  files: { put: async () => undefined, open: async () => undefined, remove: async () => undefined },
  gate,
});

describe("reading an upload whose client went away", () => {
  it("answers at once when the request was closed before reading started, and frees the gate", async () => {
    const { req, res } = partialRequest();
    req.destroy();
    const gate = createUploadGate();
    const answer = await answerUpload("jordan@example.com", "1", "4", () => readUpload(req, res), parts(gate));
    expect(answer).toMatchObject({ status: 400, body: { error: { code: "bad_request", field: "file" } } });
    expect(gate.enter()).toBeTypeOf("function");
  });

  it("answers when the client goes away in the middle of the file, and frees the gate", async () => {
    const { req, res } = partialRequest();
    const gate = createUploadGate();
    const answering = answerUpload("jordan@example.com", "1", "4", () => readUpload(req, res), parts(gate));
    // The gate is held while the file arrives.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(gate.enter()).toBeUndefined();
    req.destroy();
    expect(await answering).toMatchObject({ status: 400, body: { error: { code: "bad_request" } } });
    expect(gate.enter()).toBeTypeOf("function");
  });
});
