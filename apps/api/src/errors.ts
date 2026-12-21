import type { Response } from "express";

/**
 * Every code an error of /api/v1 can have, with its status and a message a person can read. The web app decides by the
 * status; the code and the message are for people and for later clients.
 */
const ERRORS = {
  bad_request: { status: 400, message: "The request is not valid." },
  not_signed_in: { status: 401, message: "Sign in first." },
  wrong_email_or_password: { status: 401, message: "The email or the password is not right." },
  csrf_failed: { status: 403, message: "The request did not carry the token of this session." },
  no_organisation: { status: 403, message: "Your account has no organisation." },
  not_permitted: { status: 403, message: "Your role does not allow this." },
  own_claim: { status: 403, message: "You filed this claim, so someone else must decide it." },
  conditions_open: { status: 403, message: "Clear or waive every blocking condition before approving this claim." },
  not_found: { status: 404, message: "Not found." },
  already_decided: { status: 409, message: "Someone already decided this claim." },
  details_changed: { status: 409, message: "Someone changed the details of this claim first. Reload it to see them." },
  owner_changed: { status: 409, message: "Someone changed the owner of this claim. Reload it to see who owns it now." },
  stage_changed: { status: 409, message: "Someone moved this claim to another stage first. Reload it to see where it is now." },
  condition_changed: { status: 409, message: "Someone changed this condition first. Reload the claim to see it as it is now." },
  template_changed: { status: 409, message: "Someone changed this library entry first. Reload to see it as it is now." },
  file_too_large: { status: 413, message: "Choose a file of up to 10 MB." },
  unsupported_file: { status: 415, message: "Choose a PDF, JPEG or PNG file." },
  unsupported_body: { status: 415, message: "Send the body as JSON." },
  unknown_policy: { status: 422, message: "Your organisation has no policy with this number." },
  unknown_owner: { status: 422, message: "Choose a claims handler or adjuster of your organisation." },
  stage_not_allowed: { status: 422, message: "This claim cannot move to that stage." },
  condition_move_not_allowed: { status: 422, message: "This condition cannot move to that status." },
  unknown_condition_owner: { status: 422, message: "Choose a claims handler, adjuster or manager of your organisation." },
  too_many_conditions: { status: 422, message: "A claim can have up to 50 conditions." },
  template_title_taken: { status: 422, message: "Your library already has a condition with this title." },
  too_many_templates: { status: 422, message: "A library can hold up to 100 conditions." },
  unknown_template: { status: 422, message: "Choose an active condition of your organisation's library." },
  unknown_document: { status: 422, message: "Choose a document of this claim." },
  too_many_links: { status: 422, message: "A condition can have up to 20 linked documents." },
  unknown_note: { status: 422, message: "Choose a note of this claim to correct." },
  too_many_tries: { status: 429, message: "Too many tries. Wait a few minutes, then try again." },
  busy: { status: 429, message: "Another file is being uploaded. Try again in a moment." },
  failed: { status: 500, message: "Something went wrong." },
  unavailable: { status: 503, message: "This is not available right now." },
} as const;

export type ErrorCode = keyof typeof ERRORS;

export type ErrorBody = { error: { code: ErrorCode; message: string; field?: string } };

/** An error as an answer: its status and its body. */
export type ErrorAnswer = { status: number; body: ErrorBody };

type Details = {
  /** The first input that is not valid, for a `bad_request`. */
  field?: string;
  message?: string;
  /** Only where the usual status of the code does not fit, such as 502 for a bad answer from Cognito. */
  status?: number;
};

export function apiError(code: ErrorCode, { field, message, status }: Details = {}): ErrorAnswer {
  const error: ErrorBody["error"] = { code, message: message ?? ERRORS[code].message };
  if (field !== undefined) error.field = field;
  return { status: status ?? ERRORS[code].status, body: { error } };
}

export function sendError(res: Response, code: ErrorCode, details?: Details): void {
  const { status, body } = apiError(code, details);
  res.status(status).json(body);
}
