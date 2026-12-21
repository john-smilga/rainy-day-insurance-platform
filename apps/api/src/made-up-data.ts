/** Made-up insurance companies with their policies and claims. The same size always gives the same data. */

import { createHash } from "node:crypto";
import { AUDIT_FIELDS, type AuditAction } from "./audit.js";
import type { Cause } from "./claims.js";
import madeUpPeople from "./auth/made-up-people.json" with { type: "json" };
import type { ConditionStatus } from "./conditions.js";
import { can, isRole, type Permission, type Role } from "./roles.js";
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

/** The number of a day made by `day`. */
const dayNumber = (text: string): number => Math.round((Date.parse(`${text}T00:00:00.000Z`) - FIRST_DAY) / DAY_MS);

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

/** An entry of an organisation's library of standard conditions. */
export interface Template {
  id: number;
  tenantId: number;
  title: string;
  reason: string;
  blocking: boolean;
  dueInDays: number | null;
  active: boolean;
  createdAt: string;
}

/** The made-up starter library, the same for each organisation with people, in this order. The last one is turned off. */
export const STARTER_TEMPLATES: readonly Omit<Template, "id" | "tenantId" | "createdAt">[] = [
  { title: "Police report", reason: "A theft or break-in needs the police report number and the day it was reported.", blocking: true, dueInDays: 14, active: true },
  { title: "Fire service report", reason: "A fire needs the fire service's report of the call-out.", blocking: true, dueInDays: 14, active: true },
  { title: "Photos of the damage", reason: "Clear photos of each damaged item or area, taken before repairs start.", blocking: true, dueInDays: 7, active: true },
  { title: "Repair estimate", reason: "A written estimate from a repairer, with parts and labour listed.", blocking: true, dueInDays: 14, active: true },
  { title: "Second repair estimate", reason: "A second estimate from another repairer when the amount claimed is above 10,000.", blocking: true, dueInDays: 14, active: true },
  { title: "Vet or doctor's invoice", reason: "The invoice for the treatment, with the date and what was done.", blocking: true, dueInDays: 14, active: true },
  { title: "Carrier's confirmation", reason: "The carrier's written confirmation of the delay, the cancellation or the lost bag.", blocking: true, dueInDays: 14, active: true },
  { title: "Proof of the loss", reason: "Something that shows the loss happened, such as a receipt, a photo or a written statement.", blocking: true, dueInDays: 14, active: true },
  { title: "Bank details for the payment", reason: "Needed to pay the claim; does not hold up the decision.", blocking: false, dueInDays: 30, active: true },
  { title: "Proof of ownership", reason: "A receipt or a photo showing the item belonged to the policy holder.", blocking: true, dueInDays: 14, active: false },
];

/**
 * The starter library of each organisation with people. Its ids follow the position of the organisation among those
 * with people, ten each, so filling twice gives the same rows.
 */
export function makeTemplates(tenants: readonly Tenant[], people: readonly Person[]): Template[] {
  const staffed = tenants.filter((tenant) => people.some((person) => person.tenantId === tenant.id));
  return staffed.flatMap((tenant, position) =>
    STARTER_TEMPLATES.map((entry, index) => ({ id: position * STARTER_TEMPLATES.length + index + 1, tenantId: tenant.id, ...entry, createdAt: "2025-01-01T08:00:00.000Z" })),
  );
}

/** A condition of a claim, as the seed adds it and, for one that moved, as it was moved once. */
export interface Condition {
  id: number;
  tenantId: number;
  claimId: number;
  title: string;
  reason: string;
  blocking: boolean;
  ownerId: number | null;
  dueOn: string | null;
  /** The library entry it was added from. */
  templateId: number;
  status: ConditionStatus;
  statusNote: string | null;
  createdBy: number;
  createdAt: string;
  /** 1 while it never moved, 2 after its one move. */
  version: number;
  /** Who moved it, and when, or nothing for one that is still open as added. */
  movedBy: number | null;
  movedAt: string | null;
}

/** The title of the library entry each cause needs, which holds up the approval. */
const NEEDED: Record<Cause, string> = {
  storm: "Photos of the damage",
  flood: "Photos of the damage",
  water_leak: "Photos of the damage",
  fire: "Fire service report",
  theft: "Police report",
  collision: "Repair estimate",
  accidental_damage: "Repair estimate",
  illness_or_injury: "Vet or doctor's invoice",
  travel_disruption: "Carrier's confirmation",
  lost_luggage: "Carrier's confirmation",
  other: "Proof of the loss",
};

const BANK_DETAILS = "Bank details for the payment";

const WAIVER_NOTE = "Made-up note: the photos from the earlier inspection are enough.";

/** The permission each status a seeded condition moves to needs, and so who moves it. */
const MOVED_WITH: Partial<Record<ConditionStatus, Permission>> = { received: "conditions.manage", cleared: "conditions.clear", waived: "conditions.waive" };

/** The statuses of a claim's two conditions, blocking first, which fit the claim's status, taking turns by round. */
function conditionStatuses(status: Claim["status"], round: number): [ConditionStatus, ConditionStatus] {
  if (status === "approved") return [pick(["cleared", "waived"], round), pick(["cleared", "open"], round)];
  return [pick(["open", "received", "cleared"], round), "open"];
}

/**
 * The conditions of one tenant's claims, for a tenant with people: two for every claim in every other block of four,
 * so each claim status shows with and without them, each added from the tenant's library entry of its title, whose
 * title, reason and kind it copies. The first holds up the approval and is named by the claim's cause, the second, the
 * bank details, does not. Their statuses fit the claim: on an approved claim the blocking one is cleared or waived.
 * Each is owned by the claim's owner, due the entry's days after the report, and added by its owner or else the first
 * person who may manage conditions, at 13:00 UTC of the report day, after the owner was assigned at noon. One that
 * moved did so once, at 13:00 UTC the next day, by its adder, or the first person who may clear or waive.
 */
export function makeConditions(claims: readonly Claim[], people: readonly Person[], templates: readonly Template[]): Condition[] {
  const first = (permission: Permission) => people.filter((person) => can(person.role, permission)).toSorted((one, other) => one.id - other.id)[0];
  const manager = first("conditions.manage");
  const entryOf = (tenantId: number, title: string): Template => {
    const entry = templates.find((template) => template.tenantId === tenantId && template.title === title);
    if (entry === undefined) throw new Error(`The made-up library of organisation ${tenantId} has no entry "${title}".`);
    return entry;
  };
  return claims.flatMap((claim, position): Condition[] => {
    const creator = claim.ownerId ?? manager?.id;
    if (Math.floor(position / STATUSES.length) % 2 !== 0 || creator === undefined) return [];
    const statuses = conditionStatuses(claim.status, Math.floor(position / (2 * STATUSES.length)));
    return [NEEDED[claim.cause], BANK_DETAILS].map((title, index) => {
      const entry = entryOf(claim.tenantId, title);
      const status = statuses[index] ?? "open";
      const permission = MOVED_WITH[status];
      const mover = permission === undefined ? undefined : permission === "conditions.manage" ? creator : first(permission)?.id;
      return {
        id: claim.id * 2 - 1 + index,
        tenantId: claim.tenantId,
        claimId: claim.id,
        title: entry.title,
        reason: entry.reason,
        blocking: entry.blocking,
        ownerId: claim.ownerId,
        dueOn: entry.dueInDays === null ? null : day(dayNumber(claim.reportedOn) + entry.dueInDays),
        templateId: entry.id,
        status,
        statusNote: status === "waived" ? WAIVER_NOTE : null,
        createdBy: creator,
        createdAt: `${claim.reportedOn}T13:00:00.000Z`,
        version: mover === undefined ? 1 : 2,
        movedBy: mover ?? null,
        movedAt: mover === undefined ? null : `${day(dayNumber(claim.reportedOn) + 1)}T13:00:00.000Z`,
      };
    });
  });
}

/** A staff note on a claim, as the seed adds it. */
export interface Note {
  id: number;
  tenantId: number;
  claimId: number;
  authorId: number;
  body: string;
  /** The earlier note of the same claim this one corrects, or nothing. */
  correctsId: number | null;
  createdAt: string;
}

/** The made-up texts of a claim's first note, picked in turn. */
export const NOTE_TEXTS = [
  "Made-up note: called the policy holder; photos of the damage promised by Friday.",
  "Made-up note: the repairer will send a second quote next week.",
  "Made-up note: the holder asked about the payment date; told them it follows the decision.",
  "Made-up note: the place of the incident matches the made-up police record.",
] as const;

export const CORRECTION_TEXT = "Made-up correction: the photos are promised by Monday, not Friday.";

export const SECOND_NOTE_TEXT = "Made-up note: checked the file; nothing is missing for now.";

/**
 * The notes of one tenant's claims, for a tenant with people who may add notes. Every third claim gets a note by its
 * owner, else its filer, else the first person who may add notes, at 15:00 UTC of its report day. Every sixth also gets
 * a second note by the first other person who may add notes, at 16:00 UTC: on the tenant's first claim it corrects the
 * first note, so each such tenant has one correction. Ids follow the claim's id, so filling twice gives the same rows.
 */
export function makeNotes(claims: readonly Claim[], people: readonly Person[]): Note[] {
  const writers = people.filter((person) => can(person.role, "notes.add")).toSorted((one, other) => one.id - other.id);
  const first = writers[0];
  if (first === undefined) return [];
  return claims.flatMap((claim, position): Note[] => {
    if (position % 3 !== 0) return [];
    const authorId = claim.ownerId ?? claim.filedBy ?? first.id;
    const noteA: Note = {
      id: claim.id * 2 - 1,
      tenantId: claim.tenantId,
      claimId: claim.id,
      authorId,
      body: pick(NOTE_TEXTS, position / 3),
      correctsId: null,
      createdAt: `${claim.reportedOn}T15:00:00.000Z`,
    };
    const other = writers.find((person) => person.id !== authorId);
    if (position % 6 !== 0 || other === undefined) return [noteA];
    const noteB: Note = {
      id: claim.id * 2,
      tenantId: claim.tenantId,
      claimId: claim.id,
      authorId: other.id,
      body: position === 0 ? CORRECTION_TEXT : SECOND_NOTE_TEXT,
      correctsId: position === 0 ? noteA.id : null,
      createdAt: `${claim.reportedOn}T16:00:00.000Z`,
    };
    return [noteA, noteB];
  });
}

/** The fingerprint of a note's text the history keeps: SHA-256 of its UTF-8 bytes, as hex, as PostgreSQL makes it. */
export const bodySha256 = (body: string) => createHash("sha256").update(body, "utf8").digest("hex");

/** A row of the history the seed writes itself, since it fills the tables with the triggers off. */
export interface AuditEntry {
  tenantId: number;
  actorType: "person" | "system";
  actorId: number | null;
  action: AuditAction;
  entityType: "claim" | "condition" | "template" | "note";
  entityId: string;
  /** Nothing for a row of the library, which belongs to no claim. */
  claimId: number | null;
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
 * then each condition as it was added and, for one that moved, its move, and each note by its author, all in the order
 * they happened, then the state of every claim, by the system, at the moment of the seed, then each library entry as it
 * was added, by the system at the moment of the seed. Seeded decisions name nobody, so they have no row of their own.
 */
export function makeAuditEntries(
  claims: readonly Claim[],
  assignments: readonly Assignment[],
  conditions: readonly Condition[] = [],
  templates: readonly Template[] = [],
  notes: readonly Note[] = [],
): AuditEntry[] {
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
  // Conditions sort before notes of the same moment.
  const conditionSteps = conditions.flatMap((condition): { entry: AuditEntry; kind: number; id: number; step: number }[] => {
    const subject = { tenantId: condition.tenantId, entityType: "condition" as const, entityId: String(condition.id), claimId: condition.claimId };
    const { title } = condition;
    const added: AuditEntry = {
      ...subject,
      actorType: "person",
      actorId: condition.createdBy,
      action: "condition.added",
      oldValues: null,
      newValues: valuesOf("condition.added", {
        title,
        reason: condition.reason,
        blocking: condition.blocking,
        status: "open",
        ownerId: condition.ownerId,
        dueOn: condition.dueOn,
        templateId: condition.templateId,
      }),
      occurredAt: condition.createdAt,
    };
    if (condition.movedBy === null || condition.movedAt === null) return [{ entry: added, kind: 0, id: condition.id, step: 0 }];
    const moved: AuditEntry = {
      ...subject,
      actorType: "person",
      actorId: condition.movedBy,
      action: "condition.status_changed",
      oldValues: valuesOf("condition.status_changed", { title, status: "open", statusNote: null }),
      newValues: valuesOf("condition.status_changed", { title, status: condition.status, statusNote: condition.statusNote }),
      occurredAt: condition.movedAt,
    };
    return [
      { entry: added, kind: 0, id: condition.id, step: 0 },
      { entry: moved, kind: 0, id: condition.id, step: 1 },
    ];
  });
  const noteSteps = notes.map((note) => {
    const entry: AuditEntry = {
      tenantId: note.tenantId,
      actorType: "person",
      actorId: note.authorId,
      action: "note.added",
      entityType: "note",
      entityId: String(note.id),
      claimId: note.claimId,
      oldValues: null,
      newValues: valuesOf("note.added", { correctsId: note.correctsId, bodySha256: bodySha256(note.body) }),
      occurredAt: note.createdAt,
    };
    return { entry, kind: 1, id: note.id, step: 0 };
  });
  // In the order they happened, so the history of a claim with several conditions and notes reads as it went. Those of
  // the same moment conditions first, then by id, and of one condition the add before its move.
  const conditionRows = [...conditionSteps, ...noteSteps]
    .toSorted(
      (first, second) =>
        Date.parse(first.entry.occurredAt ?? "") - Date.parse(second.entry.occurredAt ?? "") || first.kind - second.kind || first.id - second.id || first.step - second.step,
    )
    .map(({ entry }) => entry);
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
  const library = templates.toSorted(byId).map(
    (template): AuditEntry => ({
      tenantId: template.tenantId,
      actorType: "system",
      actorId: null,
      action: "template.added",
      entityType: "template",
      entityId: String(template.id),
      claimId: null,
      oldValues: null,
      newValues: valuesOf("template.added", { ...template }),
      occurredAt: null,
    }),
  );
  return [...filings, ...changes, ...conditionRows, ...states, ...library];
}
