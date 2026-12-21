import type { Request, Response } from "express";
import multer, { MulterError } from "multer";
import { apiError, type ErrorAnswer } from "../errors.js";
import { SIZE_LIMIT, type Upload } from "./documents.js";

export { SIZE_LIMIT };

/** One file in memory, in the field "file", with nothing else in the form. */
const readOne = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: SIZE_LIMIT, files: 1, fields: 0, parts: 1 },
  // Browsers send names in UTF-8.
  defParamCharset: "utf8",
}).single("file");

/** The answer for a form that is not one file of up to 10 MB in the field "file". */
export function uploadError(error: unknown): ErrorAnswer {
  if (error instanceof MulterError && error.code === "LIMIT_FILE_SIZE") return apiError("file_too_large");
  return apiError("bad_request", { field: "file", message: "Send one file in the field named file." });
}

/** The request ended before its whole body arrived, such as a client that went away. */
const GONE = apiError("bad_request", { field: "file", message: "The upload stopped before the whole file arrived." });

/**
 * Reads the file of a `multipart/form-data` request into memory. It always settles, also when the client goes away
 * before or during the upload, so whoever waits for it, such as the gate of the uploads, is always let go.
 */
export function readUpload(req: Request, res: Response): Promise<Upload | ErrorAnswer> {
  if (req.destroyed || req.readableAborted || (req.complete === false && req.socket?.destroyed === true)) return Promise.resolve(GONE);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (answer: Upload | ErrorAnswer) => {
      if (settled) return;
      settled = true;
      req.off("close", onClose);
      resolve(answer);
    };
    const onClose = () => {
      if (!req.complete) settle(GONE);
    };
    req.once("close", onClose);
    readOne(req, res, (error: unknown) => {
      if (error !== undefined && error !== null) return settle(uploadError(error));
      const { file } = req;
      settle(file === undefined ? uploadError(undefined) : { name: file.originalname, bytes: file.buffer });
    });
  });
}
