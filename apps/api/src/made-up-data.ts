/** Made-up insurance companies with their policies and claims. The same size always gives the same data. */

import { AUDIT_FIELDS, type AuditAction } from "./audit.js";
import type { Cause } from "./claims.js";
import madeUpPeople from "./auth/made-up-people.json" with { type: "json" };
import { can, isRole, type Role } from "./roles.js";
import type { Stage } from "./stages.js";

export interface Tenant {
  id: number;
  name: string;
  /** The organisation's handling deadlines in days, or nothing for the defaults. */
  assignWithinDays: number | null;
  decideWithinDays: number | null;
}

export interface Policy {
  id: number;
  tenantId: number;
  policyNumber: string;
  product: "home" | "auto" | "travel" | "pet";
  holderName: string;
  monthlyPremiumCents: number;
  startsOn: string;
  coverLimitCents: number;
  deductibleCents: number;
}

export interface Claim {
  id: number;
  tenantId: number;
  policyId: number;
  status: "open" | "in review" | "approved" | "rejected";
  description: string;
  amountCents: number;
  reportedOn: string;
  channel: "web" | "phone" | "agent";
  decidedOn: string | null;
  /** The id of the person who filed it, or nothing in an organisation without people. */
  filedBy: number | null;
  /** The id of the person who owns it, or nothing while unassigned. */
  ownerId: number | null;
  incidentOn: string;
  incidentPlace: string;
  cause: Cause;
  /** Where it is in its handling, one that fits its status. */
  stage: Stage;
}

/** A change of a claim's owner. The seed gives each owned claim one, from nobody to its owner. */
export interface Assignment {
  id: number;
  tenantId: number;
  claimId: number;
  ownerId: number;
  assignedBy: number;
  assignedAt: string;
}

/** Someone who signs in, in one organisation. */
export interface Person {
  id: number;
  tenantId: number;
  email: string;
  name: string;
  /** What the person may do in their organisation. */
  role: Role;
}

export interface Size {
  tenants: number;
  policiesPerTenant: number;
}

const COMPANIES = ["Umbrella & Sons", "Puddle Mutual", "Drizzle Direct", "Cloudburst Cover", "Galoshes Group"];
const FIRST_NAMES = ["Ada", "Bruno", "Celia", "Dario", "Edda", "Felix", "Greta", "Hugo", "Iris", "Jonas"];
const LAST_NAMES = ["Rainwater", "Mistral", "Stormfield", "Galebrook", "Thunderby", "Hailstone", "Fogwell"];
const PRODUCTS = ["home", "auto", "travel", "pet"] as const;
const STATUSES = ["open", "in review", "approved", "rejected"] as const;
const CHANNELS = ["web", "phone", "agent"] as const;
const DAMAGES = {
  home: ["Water came through the roof", "A tree fell on the garage", "The cellar was flooded"],
  auto: ["Hail dented the bonnet", "The car slid on a wet road", "A branch broke the windscreen"],
  travel: ["The flight was cancelled by a storm", "The luggage got lost", "The ferry did not sail"],
  pet: ["The dog ate an umbrella", "The cat slipped on wet tiles", "The rabbit caught a cold"],
} as const;
// The cause beside each damage above, in the same order.
const CAUSES_OF = {
  home: ["storm", "storm", "flood"],
  auto: ["storm", "collision", "accidental_damage"],
  travel: ["travel_disruption", "lost_luggage", "travel_disruption"],
  pet: ["illness_or_injury", "illness_or_injury", "illness_or_injury"],
} as const satisfies Record<(typeof PRODUCTS)[number], readonly [Cause, Cause, Cause]>;
// Made-up places, picked with the same index as the damage.
const PLACES = {
  home: ["14 Puddle Lane, Drizzleton", "3 Cloud Row, Mistford", "Cellar of 9 Brook Street, Rainport"],
  auto: ["Car park on Gale Street, Mistford", "Ring road near Drizzleton", "Forest road outside Rainport"],
  travel: ["Rainport airport", "Drizzleton station", "Rainport ferry terminal"],
  pet: ["At home", "Kitchen at home", "Garden hutch at home"],
} as const;

/** The made-up cover of each product, in cents. The migration 0011_claim_file.sql gives policies that are already there the same. */
export const COVER = {
  home: { coverLimitCents: 25_000_000, deductibleCents: 100_000 },
  auto: { coverLimitCents: 5_000_000, deductibleCents: 50_000 },
  travel: { coverLimitCents: 1_000_000, deductibleCents: 10_000 },
  pet: { coverLimitCents: 750_000, deductibleCents: 25_000 },
} as const;

const DAY_MS = 24 * 60 * 60_000;
const FIRST_DAY = Date.UTC(2026, 0, 1);

/** Walks through a list again and again. */
function pick<T>(list: readonly [T, ...T[]], index: number): T {
  return list[index % list.length] ?? list[0];
}

/**
 * A stage that fits the status, taking turns by round, so every stage shows in every organisation: open claims filed or
 * gathering evidence, claims in review in review, approved ones decided, paying or closed, rejected ones decided or closed.
 */
export function stageFor(status: Claim["status"], round: number): Stage {
  if (status === "open") return pick(["filed", "gathering_evidence"], round);
  if (status === "in review") return "in_review";
  if (status === "approved") return pick(["decided", "paying", "closed"], round);
  return pick(["decided", "closed"], round);
}

const day = (number: number): string => new Date(FIRST_DAY + number * DAY_MS).toISOString().slice(0, 10);

export function makeTenants({ tenants }: Size): Tenant[] {
  return Array.from({ length: tenants }, (_, index) => {
    const round = Math.floor(index / COMPANIES.length);
    const name = COMPANIES[index % COMPANIES.length] ?? "Company";
    // Only the first organisation has deadlines of its own; the others use the defaults.
    const days = index === 0 ? { assignWithinDays: 2, decideWithinDays: 21 } : { assignWithinDays: null, decideWithinDays: null };
    return { id: index + 1, name: round === 0 ? name : `${name} ${round + 1}`, ...days };
  });
}

/**
 * The filer of the claim at this position among a tenant's claims. The statuses repeat every four claims, so the turn
 * moves on by one more after each round of people, and every person files claims of every status.
 */
function filerAt<T>(filers: readonly T[], position: number): T | undefined {
  if (filers.length === 0) return undefined;
  return filers[(position + Math.floor(position / filers.length)) % filers.length];
}

/**
 * The owner of the claim at this position among a tenant's claims. The statuses repeat every four claims, so each block
 * of four goes to one owner, and every owner has claims of every status. Every third block leaves its open claim
 * unassigned, so the queue of claims nobody owns is never empty. Without owners, or without a manager to assign them,
 * nothing is owned.
 */
function ownerAt(owners: readonly Person[], assigner: Person | undefined, position: number, status: Claim["status"]): Person | undefined {
  if (owners.length === 0 || assigner === undefined) return undefined;
  const block = Math.floor(position / STATUSES.length);
  if (status === "open" && block % 3 === 2) return undefined;
  return owners[block % owners.length];
}

/**
 * The policies of one tenant, with a claim for every third of them, each filed by one of the tenant's people, and owned
 * by one of its people who may own claims, as assigned by the manager on the day it was reported.
 */
export function makePolicies(
  tenant: Tenant,
  { policiesPerTenant }: Size,
  filers: readonly Person[] = [],
  owners: readonly Person[] = [],
  assigner?: Person,
): { policies: Policy[]; claims: Claim[]; assignments: Assignment[] } {
  const policies: Policy[] = [];
  const claims: Claim[] = [];
  const assignments: Assignment[] = [];
  for (let index = 0; index < policiesPerTenant; index += 1) {
    const id = (tenant.id - 1) * policiesPerTenant + index + 1;
    const product = pick(PRODUCTS, id);
    policies.push({
      id,
      tenantId: tenant.id,
      policyNumber: `RD-${String(id).padStart(8, "0")}`,
      product,
      holderName: `${FIRST_NAMES[id % FIRST_NAMES.length]} ${LAST_NAMES[id % LAST_NAMES.length]}`,
      monthlyPremiumCents: 1_500 + ((id * 137) % 12_000),
      startsOn: day(id % 180),
      ...COVER[product],
    });
    if (index % 3 !== 0) continue;
    const status = pick(STATUSES, Math.floor(index / 3));
    const reported = 180 + (id % 150);
    const owner = ownerAt(owners, assigner, claims.length, status);
    if (owner !== undefined && assigner !== undefined) {
      // The claim's own id, so filling twice gives the same rows.
      assignments.push({ id, tenantId: tenant.id, claimId: id, ownerId: owner.id, assignedBy: assigner.id, assignedAt: `${day(reported)}T12:00:00.000Z` });
    }
    const damage = Math.floor(id / 4);
    claims.push({
      // Every policy has room for one claim, so the numbers never meet.
      id,
      tenantId: tenant.id,
      policyId: id,
      status,
      description: pick(DAMAGES[product], damage),
      amountCents: 10_000 + ((id * 7_919) % 900_000),
      reportedOn: day(reported),
      channel: pick(CHANNELS, Math.floor(index / 3)),
      decidedOn: status === "approved" || status === "rejected" ? day(reported + 3 + (id % 20)) : null,
      filedBy: filerAt(filers, claims.length)?.id ?? null,
      ownerId: owner?.id ?? null,
      incidentOn: day(reported - (id % 6)),
      incidentPlace: pick(PLACES[product], damage),
      cause: pick(CAUSES_OF[product], damage),
      // Each round of twelve policies holds one claim of each status.
      stage: stageFor(status, Math.floor(index / 12)),
    });
  }
  return { policies, claims, assignments };
}

/**
 * The made-up people who sign in, numbered in the order of their file, each where its organisation exists. An unknown
 * role in the file throws, so a typo fails the tests and the seed.
 */
export function makePeople(tenants: readonly Tenant[]): Person[] {
  return madeUpPeople
    .map((person, index) => {
      if (!isRole(person.role)) throw new Error(`The made-up person ${person.key} has an unknown role.`);
      return { id: index + 1, tenantId: person.organisationId, email: person.email.toLowerCase(), name: person.name, role: person.role };
    })
    .filter((person) => tenants.some((tenant) => tenant.id === person.tenantId));
}

/** The people who may file claims, in id order. */
export function filersOf(people: readonly Person[]): Person[] {
  return people.filter((person) => can(person.role, "claims.file")).toSorted((first, second) => first.id - second.id);
}

/** The people who may own claims, in id order. */
export function ownersOf(people: readonly Person[]): Person[] {
  return people.filter((person) => can(person.role, "claims.own")).toSorted((first, second) => first.id - second.id);
}

/** The people who may assign claims, in id order. */
export function assignersOf(people: readonly Person[]): Person[] {
  return people.filter((person) => can(person.role, "claims.assign")).toSorted((first, second) => first.id - second.id);
}

/** A row of the history the seed writes itself, since it fills the tables with the triggers off. */
export interface AuditEntry {
  tenantId: number;
  actorType: "person" | "system";
  actorId: number | null;
  action: AuditAction;
  entityType: "claim";
  entityId: string;
  claimId: number;
  oldValues: Record<string, unknown> | null;
  newValues: Record<string, unknown>;
  /** Nothing for the moment of the seed itself. */
  occurredAt: string | null;
}

/** The values of an action, with exactly its keys from `AUDIT_FIELDS`, in that order. */
function valuesOf(action: AuditAction, values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(AUDIT_FIELDS[action].map((key) => [key, values[key] ?? null]));
}

/**
 * The history of one tenant's seeded claims, in a fixed order, so filling twice gives the same rows: each filing by its
 * filer at 9:00 UTC of the day it was reported, then each change of owner by the person who made it, at its moment,
 * then the state of every claim, by the system, at the moment of the seed. Seeded decisions name nobody, so they have
 * no row of their own.
 */
export function makeAuditEntries(claims: readonly Claim[], assignments: readonly Assignment[]): AuditEntry[] {
  const byId = (first: { id: number }, second: { id: number }) => first.id - second.id;
  const ordered = claims.toSorted(byId);
  const about = (claim: { tenantId: number; id: number }) => ({ tenantId: claim.tenantId, entityType: "claim" as const, entityId: String(claim.id), claimId: claim.id });
  const filings = ordered.flatMap((claim): AuditEntry[] =>
    claim.filedBy === null
      ? []
      : [
          {
            ...about(claim),
            actorType: "person",
            actorId: claim.filedBy,
            action: "claim.filed",
            oldValues: null,
            newValues: valuesOf("claim.filed", {
              policyId: claim.policyId,
              status: "open",
              description: claim.description,
              amountCents: claim.amountCents,
              reportedOn: claim.reportedOn,
              channel: claim.channel,
              filedById: claim.filedBy,
              incidentOn: claim.incidentOn,
              incidentPlace: claim.incidentPlace,
              cause: claim.cause,
            }),
            occurredAt: `${claim.reportedOn}T09:00:00.000Z`,
          },
        ],
  );
  const changes = assignments.toSorted((first, second) => first.claimId - second.claimId || first.id - second.id).map(
    (assignment): AuditEntry => ({
      ...about({ tenantId: assignment.tenantId, id: assignment.claimId }),
      actorType: "person",
      actorId: assignment.assignedBy,
      action: "claim.owner_changed",
      oldValues: valuesOf("claim.owner_changed", { ownerId: null }),
      newValues: valuesOf("claim.owner_changed", { ownerId: assignment.ownerId }),
      occurredAt: assignment.assignedAt,
    }),
  );
  const states = ordered.map(
    (claim): AuditEntry => ({
      ...about(claim),
      actorType: "system",
      actorId: null,
      action: "claim.recorded",
      oldValues: null,
      newValues: valuesOf("claim.recorded", { status: claim.status, decidedOn: claim.decidedOn, ownerId: claim.ownerId, stage: claim.stage }),
      occurredAt: null,
    }),
  );
  return [...filings, ...changes, ...states];
}
