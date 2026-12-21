import { apiError, type ErrorAnswer } from "./errors.js";
import type { Query } from "./fill-database.js";
import type { LoadOrganisationOverview, Overview } from "./overview.js";
import { can, isRole, type Permission, type Role } from "./roles.js";

/** The organisation a person belongs to. */
export type Organisation = { id: number; name: string };

/** The organisation a person belongs to, with their role in it and their id in `people`. */
export type Membership = Organisation & { role: Role; personId: number };

/** The membership of the person with this email, or nothing when nobody in the table has it. */
export type FindOrganisation = (email: string) => Promise<Membership | undefined>;

const FIND = `
  SELECT tenants.id, tenants.name, people.id AS "personId", people.role
  FROM people
  JOIN tenants ON tenants.id = people.tenant_id
  WHERE people.email = $1
`;

/** A row of the lookup. A role this API does not know counts as no organisation: closed, never open. */
function readMembership(row: unknown): Membership | undefined {
  if (typeof row !== "object" || row === null || !("id" in row) || !("name" in row) || !("personId" in row) || !("role" in row)) return undefined;
  const { id, name, personId, role } = row;
  if (typeof id !== "number" || typeof name !== "string" || !isRole(role)) return undefined;
  if (typeof personId !== "number" || !Number.isInteger(personId) || personId < 1) return undefined;
  return { id, name, role, personId };
}

/**
 * Finds the person by the email of their checked ID token. Emails are kept in lower case. The role is read on every
 * request, so a changed role counts at the next one.
 */
export function createOrganisationLookup(query: Query): FindOrganisation {
  return async (email) => {
    const { rows } = await query(FIND, [email.trim().toLowerCase()]);
    return readMembership(rows[0]);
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

/** The organisation in the address with the person's role and id when it is their own and the role allows, else the error. */
export type OrganisationCheck = { ok: true; id: number; role: Role; personId: number } | { ok: false; answer: ErrorAnswer };

/**
 * Checks the organisation named in the address against the signed-in person with this email, then whether their role
 * has the permission. The id of another organisation gets the same 404 as one that does not exist, whatever the role,
 * so nobody learns which ids are taken.
 */
export async function checkOrganisation(email: string, idInAddress: unknown, find: FindOrganisation, permission: Permission): Promise<OrganisationCheck> {
  const id = readId(idInAddress);
  if (id === undefined) return { ok: false, answer: apiError("not_found") };
  const membership = await find(email);
  if (membership === undefined) return { ok: false, answer: apiError("no_organisation") };
  if (membership.id !== id) return { ok: false, answer: apiError("not_found") };
  if (!can(membership.role, permission)) return { ok: false, answer: apiError("not_permitted") };
  return { ok: true, id, role: membership.role, personId: membership.personId };
}

export type OrganisationAnswer = { status: 200; body: Overview } | ErrorAnswer;

/** The overview of the organisation named in the address, for the signed-in person with this email. */
export async function answerOrganisationOverview(
  email: string,
  idInAddress: unknown,
  find: FindOrganisation,
  load: LoadOrganisationOverview,
): Promise<OrganisationAnswer> {
  const checked = await checkOrganisation(email, idInAddress, find, "claims.view");
  return checked.ok ? { status: 200, body: await load(checked.id) } : checked.answer;
}
