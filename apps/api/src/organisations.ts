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
const LARGEST_ID = 2_147_483_647;

/** The id of an organisation in an address, when it is a positive whole number. */
export function readOrganisationId(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) return undefined;
  const id = Number(value);
  return id <= LARGEST_ID ? id : undefined;
}

export type OrganisationAnswer =
  | { status: 200; body: Overview }
  | { status: 403; body: { status: "no_organisation" } }
  | { status: 404; body: { status: "not found" } };

const NOT_FOUND: OrganisationAnswer = { status: 404, body: { status: "not found" } };

/**
 * The overview of the organisation named in the address, for the signed-in person with this email. The id of another
 * organisation gets the same 404 as one that does not exist, so nobody learns which ids are taken.
 */
export async function answerOrganisationOverview(
  email: string,
  idInAddress: unknown,
  find: FindOrganisation,
  load: LoadOrganisationOverview,
): Promise<OrganisationAnswer> {
  const id = readOrganisationId(idInAddress);
  if (id === undefined) return NOT_FOUND;
  const organisation = await find(email);
  if (organisation === undefined) return { status: 403, body: { status: "no_organisation" } };
  if (organisation.id !== id) return NOT_FOUND;
  return { status: 200, body: await load(id) };
}
