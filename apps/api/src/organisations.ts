import { apiError, type ErrorAnswer } from "./errors.js";
import type { Query } from "./fill-database.js";
import type { LoadOrganisationOverview, Overview } from "./overview.js";

/** The organisation a person belongs to. */
export type Organisation = { id: number; name: string };

/** The organisation of the person with this email, or nothing when nobody in the table has it. */
export type FindOrganisation = (email: string) => Promise<Organisation | undefined>;

const FIND = `
  SELECT tenants.id, tenants.name
  FROM people
  JOIN tenants ON tenants.id = people.tenant_id
  WHERE people.email = $1
`;

function readOrganisation(row: unknown): Organisation | undefined {
  if (typeof row !== "object" || row === null || !("id" in row) || !("name" in row)) return undefined;
  const { id, name } = row;
  return typeof id === "number" && typeof name === "string" ? { id, name } : undefined;
}

/** Finds the person by the email of their checked ID token. Emails are kept in lower case. */
export function createOrganisationLookup(query: Query): FindOrganisation {
  return async (email) => {
    const { rows } = await query(FIND, [email.trim().toLowerCase()]);
    return readOrganisation(rows[0]);
  };
}

/** The largest id an integer column holds. */
export const LARGEST_ID = 2_147_483_647;

/** An id in an address, such as that of an organisation or a claim, when it is a positive whole number. */
export function readId(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) return undefined;
  const id = Number(value);
  return id <= LARGEST_ID ? id : undefined;
}

/** The id of the organisation in the address when it is the person's own, else the error to answer. */
export type OrganisationCheck = { ok: true; id: number } | { ok: false; answer: ErrorAnswer };

/**
 * Checks the organisation named in the address against the signed-in person with this email. The id of another
 * organisation gets the same 404 as one that does not exist, so nobody learns which ids are taken.
 */
export async function checkOrganisation(email: string, idInAddress: unknown, find: FindOrganisation): Promise<OrganisationCheck> {
  const id = readId(idInAddress);
  if (id === undefined) return { ok: false, answer: apiError("not_found") };
  const organisation = await find(email);
  if (organisation === undefined) return { ok: false, answer: apiError("no_organisation") };
  if (organisation.id !== id) return { ok: false, answer: apiError("not_found") };
  return { ok: true, id };
}

export type OrganisationAnswer = { status: 200; body: Overview } | ErrorAnswer;

/** The overview of the organisation named in the address, for the signed-in person with this email. */
export async function answerOrganisationOverview(
  email: string,
  idInAddress: unknown,
  find: FindOrganisation,
  load: LoadOrganisationOverview,
): Promise<OrganisationAnswer> {
  const checked = await checkOrganisation(email, idInAddress, find);
  return checked.ok ? { status: 200, body: await load(checked.id) } : checked.answer;
}
