import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { fillDatabase, readSize, type Query } from "./fill-database.js";
import { retryOnLock } from "./lock-retry.js";

function fakeDatabase(failAt?: string) {
  const done: string[] = [];
  const query: Query = async (sql) => {
    done.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
    if (failAt && sql.startsWith(failAt)) throw new Error("made up");
    return { rows: [] };
  };
  return { done, query };
}

test("fills the tables in one go, with the history off and on again, and counts the rows", async () => {
  const { done, query } = fakeDatabase();
  expect(await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 })).toEqual({
    tenants: 2,
    people: 8,
    policies: 60,
    claims: 20,
    assignments: 18,
    // Two for each of six claims of each tenant: those in the first and third block of four.
    conditions: 24,
    // The ten starter entries of each of the two organisations with people.
    templates: 20,
    // A note on every third claim of each tenant, four, and a second one on every sixth, two.
    notes: 12,
    // Every claim filed by someone, every change of owner, every condition added and the eight that moved, every
    // note, every claim's state, and every entry of the library.
    auditEntries: 20 + 18 + 24 + 8 + 12 + 20 + 20,
  });
  expect(done.slice(0, 18)).toEqual([
    "BEGIN",
    "ALTER TABLE claims",
    "ALTER TABLE claims",
    "ALTER TABLE documents",
    "ALTER TABLE claim_conditions",
    "ALTER TABLE claim_conditions",
    "ALTER TABLE claim_conditions",
    "ALTER TABLE condition_templates",
    "ALTER TABLE condition_templates",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE claim_notes",
    "ALTER TABLE audit_log",
    "TRUNCATE audit_log RESTART",
    // Without a restart: the numbers of the events go on.
    "TRUNCATE event_outbox",
  ]);
  // The links first: they point at documents and conditions.
  expect(done.slice(18, 28)).toEqual([
    "DELETE FROM condition_documents",
    "DELETE FROM documents",
    "DELETE FROM claim_assignments",
    "DELETE FROM claim_conditions",
    "DELETE FROM condition_templates",
    "DELETE FROM claim_notes",
    "DELETE FROM claims",
    "DELETE FROM policies",
    "DELETE FROM people",
    "DELETE FROM tenants",
  ]);
  const inserts = done.filter((sql) => sql.startsWith("INSERT"));
  expect(new Set(inserts)).toEqual(
    new Set([
      "INSERT INTO tenants",
      "INSERT INTO people",
      "INSERT INTO policies",
      "INSERT INTO claims",
      "INSERT INTO claim_assignments",
      "INSERT INTO condition_templates",
      "INSERT INTO claim_conditions",
      "INSERT INTO claim_notes",
      "INSERT INTO audit_log",
      "INSERT INTO audit_log_start",
      "INSERT INTO event_outbox_start",
    ]),
  );
  expect(inserts.lastIndexOf("INSERT INTO claim_assignments")).toBeGreaterThan(inserts.indexOf("INSERT INTO claims"));
  // The library of each organisation goes in right before its conditions, which name its entries.
  expect(inserts.indexOf("INSERT INTO condition_templates")).toBe(inserts.indexOf("INSERT INTO claim_assignments") + 1);
  expect(inserts.indexOf("INSERT INTO claim_conditions")).toBe(inserts.indexOf("INSERT INTO condition_templates") + 1);
  // The notes after the conditions, before their history.
  expect(inserts.indexOf("INSERT INTO claim_notes")).toBe(inserts.indexOf("INSERT INTO claim_conditions") + 1);
  expect(inserts.indexOf("INSERT INTO audit_log")).toBe(inserts.indexOf("INSERT INTO claim_notes") + 1);
  expect(inserts.indexOf("INSERT INTO people")).toBe(inserts.indexOf("INSERT INTO tenants") + 1);
  expect(inserts.indexOf("INSERT INTO audit_log")).toBeGreaterThan(inserts.indexOf("INSERT INTO claim_assignments"));
  expect(inserts.at(-2)).toBe("INSERT INTO audit_log_start");
  expect(inserts.at(-1)).toBe("INSERT INTO event_outbox_start");
  expect(done.slice(-22)).toEqual([
    "ALTER SEQUENCE claims_id_seq",
    "ALTER SEQUENCE claim_assignments_id_seq",
    "ALTER SEQUENCE claim_conditions_id_seq",
    "ALTER SEQUENCE condition_templates_id_seq",
    "ALTER SEQUENCE condition_documents_id_seq",
    "ALTER SEQUENCE claim_notes_id_seq",
    "ALTER TABLE claims",
    "ALTER TABLE claims",
    "ALTER TABLE documents",
    "ALTER TABLE claim_conditions",
    "ALTER TABLE claim_conditions",
    "ALTER TABLE claim_conditions",
    "ALTER TABLE condition_templates",
    "ALTER TABLE condition_templates",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE condition_documents",
    "ALTER TABLE claim_notes",
    "ALTER TABLE audit_log",
    "COMMIT",
  ]);
  expect(done.some((sql) => sql.includes("setval"))).toBe(false);
});

test("turns exactly the triggers of the history and the guard of the conditions off, then on again, and moves the numbers past the seed's", async () => {
  const said: { sql: string; values: unknown[] | undefined }[] = [];
  await fillDatabase(
    async (sql, values) => {
      said.push({ sql, values });
      return { rows: [] };
    },
    { tenants: 2, policiesPerTenant: 30 },
  );
  const triggers = said.filter(({ sql }) => sql.startsWith("ALTER TABLE")).map(({ sql }) => sql);
  expect(triggers).toEqual([
    "ALTER TABLE claims DISABLE TRIGGER audit_claims_insert",
    "ALTER TABLE claims DISABLE TRIGGER audit_claims_update",
    "ALTER TABLE documents DISABLE TRIGGER audit_documents_insert",
    "ALTER TABLE claim_conditions DISABLE TRIGGER audit_claim_conditions_insert",
    "ALTER TABLE claim_conditions DISABLE TRIGGER audit_claim_conditions_update",
    "ALTER TABLE claim_conditions DISABLE TRIGGER claim_conditions_guard",
    "ALTER TABLE condition_templates DISABLE TRIGGER audit_condition_templates_insert",
    "ALTER TABLE condition_templates DISABLE TRIGGER audit_condition_templates_update",
    "ALTER TABLE condition_documents DISABLE TRIGGER audit_condition_documents_insert",
    "ALTER TABLE condition_documents DISABLE TRIGGER audit_condition_documents_update",
    "ALTER TABLE condition_documents DISABLE TRIGGER condition_documents_guard",
    "ALTER TABLE condition_documents DISABLE TRIGGER condition_documents_step_insert",
    "ALTER TABLE condition_documents DISABLE TRIGGER condition_documents_step_update",
    "ALTER TABLE claim_notes DISABLE TRIGGER audit_claim_notes_insert",
    "ALTER TABLE audit_log DISABLE TRIGGER audit_log_outbox",
    "ALTER TABLE claims ENABLE TRIGGER audit_claims_insert",
    "ALTER TABLE claims ENABLE TRIGGER audit_claims_update",
    "ALTER TABLE documents ENABLE TRIGGER audit_documents_insert",
    "ALTER TABLE claim_conditions ENABLE TRIGGER audit_claim_conditions_insert",
    "ALTER TABLE claim_conditions ENABLE TRIGGER audit_claim_conditions_update",
    "ALTER TABLE claim_conditions ENABLE TRIGGER claim_conditions_guard",
    "ALTER TABLE condition_templates ENABLE TRIGGER audit_condition_templates_insert",
    "ALTER TABLE condition_templates ENABLE TRIGGER audit_condition_templates_update",
    "ALTER TABLE condition_documents ENABLE TRIGGER audit_condition_documents_insert",
    "ALTER TABLE condition_documents ENABLE TRIGGER audit_condition_documents_update",
    "ALTER TABLE condition_documents ENABLE TRIGGER condition_documents_guard",
    "ALTER TABLE condition_documents ENABLE TRIGGER condition_documents_step_insert",
    "ALTER TABLE condition_documents ENABLE TRIGGER condition_documents_step_update",
    "ALTER TABLE claim_notes ENABLE TRIGGER audit_claim_notes_insert",
    "ALTER TABLE audit_log ENABLE TRIGGER audit_log_outbox",
  ]);
  // The guard of approvals, the version of library entries and the guard of the notes stay on: the seed only inserts
  // claims, entries and notes.
  expect(triggers.join()).not.toContain("claims_approval_guard");
  expect(triggers.join()).not.toContain("condition_templates_version");
  expect(triggers.join()).not.toContain("claim_notes_no_update");
  // The highest seeded claim is policy 58, the highest change of owner that claim too.
  expect(said.filter(({ sql }) => sql.startsWith("ALTER SEQUENCE")).map(({ sql }) => sql)).toEqual([
    "ALTER SEQUENCE claims_id_seq RESTART WITH 59",
    "ALTER SEQUENCE claim_assignments_id_seq RESTART WITH 59",
    // The highest condition is the second of the claim of policy 58.
    "ALTER SEQUENCE claim_conditions_id_seq RESTART WITH 117",
    // The library of the second organisation ends at 20.
    "ALTER SEQUENCE condition_templates_id_seq RESTART WITH 21",
    // The seed makes no links.
    "ALTER SEQUENCE condition_documents_id_seq RESTART WITH 1",
    // The highest note is the first of the claim of policy 58.
    "ALTER SEQUENCE claim_notes_id_seq RESTART WITH 116",
  ]);
  const start = said.find(({ sql }) => sql.startsWith("INSERT INTO audit_log_start"));
  expect(start?.sql).toContain("now()");
  expect(start?.values).toEqual([58]);
  // The boundary of the history is the highest row the seed wrote itself.
  expect(start?.sql).toContain("last_audit_before");
  expect(start?.sql).toContain("(SELECT coalesce(max(id), 0) FROM audit_log)");
});

test("empties the events with the history, never restarting their numbers, and starts them after the seed's history", async () => {
  const said: string[] = [];
  await fillDatabase(
    async (sql) => {
      said.push(sql);
      return { rows: [] };
    },
    { tenants: 2, policiesPerTenant: 30 },
  );
  const at = (sql: string) => said.indexOf(sql);
  // The seed's history never becomes events: the trigger is off before the history is emptied, and on again after.
  expect(at("ALTER TABLE audit_log DISABLE TRIGGER audit_log_outbox")).toBeLessThan(at("TRUNCATE audit_log RESTART IDENTITY"));
  expect(at("TRUNCATE event_outbox")).toBe(at("TRUNCATE audit_log RESTART IDENTITY") + 1);
  expect(said.filter((sql) => /event_outbox/.test(sql) && /RESTART|setval/.test(sql))).toEqual([]);
  const start = said.findIndex((sql) => sql.startsWith("INSERT INTO event_outbox_start"));
  expect(start).toBeGreaterThan(said.findIndex((sql) => sql.startsWith("INSERT INTO audit_log_start")));
  expect(start).toBeLessThan(at("ALTER TABLE audit_log ENABLE TRIGGER audit_log_outbox"));
  expect(said[start]).toContain("SELECT 1, now(), (SELECT coalesce(max(id), 0) FROM audit_log)");
  expect(said[start]).toContain("ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at, last_audit_before = excluded.last_audit_before");
  // The requirement of the consumers is the migrations' alone.
  expect(said.join("\n")).not.toContain("event_consumer_requirement");
});

/** A database error with this code, as PostgreSQL gives it. */
const failedWith = (code: string) => Object.assign(new Error("made up"), { code });

/** The fill, run as the seed runs it: again when it met a lock. Fails once at its first truncate with this error. */
async function fillOnLock(error: Error) {
  const starts: string[] = [];
  let failed = false;
  const query: Query = async (sql) => {
    if (sql === "BEGIN") starts.push(sql);
    if (sql.startsWith("TRUNCATE audit_log") && !failed) {
      failed = true;
      throw error;
    }
    return { rows: [] };
  };
  const retries: string[] = [];
  const fill = retryOnLock(() => fillDatabase(query, { tenants: 2, policiesPerTenant: 30 }), {
    wait: async () => undefined,
    random: () => 0.5,
    onRetry: (_attempt, code) => retries.push(code),
  });
  return { fill, starts, retries };
}

test.each(["40P01", "55P03"])("a fill that met a lock with %s runs again from the start, and its second run counts", async (code) => {
  const { fill, starts, retries } = await fillOnLock(failedWith(code));
  await expect(fill).resolves.toMatchObject({ tenants: 2, claims: 20 });
  expect(starts).toEqual(["BEGIN", "BEGIN"]);
  expect(retries).toEqual([code]);
});

test("a fill that failed for another reason is not run again", async () => {
  const error = failedWith("23505");
  const { fill, starts, retries } = await fillOnLock(error);
  await expect(fill).rejects.toBe(error);
  expect(starts).toEqual(["BEGIN"]);
  expect(retries).toEqual([]);
});

test("the seed runs the fill again when it met a lock, and logs each new run with its code", () => {
  const seed = readFileSync(new URL("./seed.ts", import.meta.url), "utf8");
  expect(seed).toContain("await retryOnLock(() => fillOnce(size), {");
  expect(seed).toContain("new pg.Client(seedClientSettings(config))");
  expect(seed).toContain('log.warn({ event: "seed", code, attempt, waitMs }, "the seed met a lock and runs again")');
});

test("writes the history of each tenant in batches right after its rows, never all of it at once", async () => {
  const done: { table: string; rows: number }[] = [];
  await fillDatabase(
    async (sql, values) => {
      const table = /^INSERT INTO (\w+)/.exec(sql)?.[1];
      if (table !== undefined && table !== "audit_log_start" && table !== "event_outbox_start") done.push({ table, rows: JSON.parse(String(values?.[0])).length });
      return { rows: [] };
    },
    { tenants: 2, policiesPerTenant: 3_100 },
  );
  const history = done.filter(({ table }) => table === "audit_log");
  expect(history.length).toBeGreaterThan(4);
  expect(history.every(({ rows }) => rows <= 1_000)).toBe(true);
  // The first tenant's history goes in before the second tenant's policies.
  const tables = done.map(({ table }) => table);
  expect(tables.indexOf("audit_log")).toBeLessThan(tables.lastIndexOf("policies"));
  expect(tables.at(-1)).toBe("audit_log");
});

test("writes the history by tenant, the rows with their own moment before those at the moment of the seed", async () => {
  const batches: { sql: string; rows: { tenant_id: number; action: string; occurred_at?: string }[] }[] = [];
  await fillDatabase(
    async (sql, values) => {
      if (sql.startsWith("INSERT INTO audit_log ")) batches.push({ sql, rows: JSON.parse(String(values?.[0])) });
      return { rows: [] };
    },
    { tenants: 2, policiesPerTenant: 30 },
  );
  expect(batches.map(({ sql, rows }) => [rows[0]?.tenant_id, sql.includes("occurred_at")])).toEqual([
    [1, true],
    [1, false],
    [2, true],
    [2, false],
  ]);
  expect(batches.filter(({ sql }) => sql.includes("occurred_at")).every(({ rows }) => rows.every((row) => row.action !== "claim.recorded"))).toBe(true);
  // Only the states of the claims and the adding of each library entry happen at the moment of the seed.
  const untimed = batches.filter(({ sql }) => !sql.includes("occurred_at")).flatMap(({ rows }) => rows);
  expect(untimed.every((row) => ["claim.recorded", "template.added"].includes(row.action) && !("occurred_at" in row))).toBe(true);
  expect(untimed.filter((row) => row.action === "template.added").map((row) => row.tenant_id)).toEqual([...Array(10).fill(1), ...Array(10).fill(2)]);
});

test("a failure leaves the tables as they were", async () => {
  const { done, query } = fakeDatabase("INSERT INTO policies");
  await expect(fillDatabase(query, { tenants: 1, policiesPerTenant: 1 })).rejects.toThrow("made up");
  expect(done.at(-1)).toBe("ROLLBACK");
  expect(done).not.toContain("COMMIT");
});

test("the size is small unless a number says otherwise", () => {
  expect(readSize({})).toEqual({ tenants: 5, policiesPerTenant: 100 });
  expect(readSize({ POLICIES_PER_TENANT: "20000" }).policiesPerTenant).toBe(20_000);
  for (const value of ["", "0", "-1", "1e3", "1000000"]) expect(() => readSize({ POLICIES_PER_TENANT: value })).toThrow("POLICIES_PER_TENANT");
});

test("seeded claims that are decided name nobody who decided, and carry no note", async () => {
  const claimInserts: string[] = [];
  const query: Query = async (sql) => {
    if (sql.startsWith("INSERT INTO claims")) claimInserts.push(sql);
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 1, policiesPerTenant: 30 });
  expect(claimInserts.length).toBeGreaterThan(0);
  for (const sql of claimInserts) expect(sql).not.toMatch(/decided_by|decision_note/);
});

test("seeded claims name the person who filed them", async () => {
  const claimInserts: { sql: string; rows: unknown }[] = [];
  const query: Query = async (sql, values) => {
    if (sql.startsWith("INSERT INTO claims")) claimInserts.push({ sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 });
  expect(claimInserts).toHaveLength(2);
  // Only people who may file: the admins, Quinn (5) and Drew (8), never do.
  const people = [
    [1, 3, 4],
    [2, 6, 7],
  ];
  claimInserts.forEach(({ sql, rows }, index) => {
    expect(sql).toMatch(/INSERT INTO claims \([^)]*filed_by[^)]*\)/);
    expect(sql).toContain("filed_by integer");
    expect(Array.isArray(rows)).toBe(true);
    for (const row of rows as { filed_by: unknown }[]) expect(people[index]).toContain(row.filed_by);
  });
});

test("seeded people carry their roles", async () => {
  const peopleInserts: { sql: string; rows: unknown }[] = [];
  const query: Query = async (sql, values) => {
    if (sql.startsWith("INSERT INTO people")) peopleInserts.push({ sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 3 });
  expect(peopleInserts).toHaveLength(1);
  expect(peopleInserts[0]?.sql).toMatch(/INSERT INTO people \([^)]*role[^)]*\)/);
  expect(peopleInserts[0]?.sql).toContain("role text");
  expect((peopleInserts[0]?.rows as { role: unknown }[]).map(({ role }) => role)).toEqual(["manager", "manager", "handler", "adjuster", "admin", "handler", "adjuster", "admin"]);
});

test("seeded claims name their owner, and each owned claim has its change of owner", async () => {
  const claims: { owner_id: unknown; id: unknown }[] = [];
  const changes: { sql: string; rows: { claim_id: unknown; owner_id: unknown; assigned_by: unknown; assigned_at: unknown }[] }[] = [];
  const query: Query = async (sql, values) => {
    if (sql.startsWith("INSERT INTO claims")) {
      expect(sql).toMatch(/INSERT INTO claims \([^)]*owner_id[^)]*\)/);
      claims.push(...JSON.parse(String(values?.[0])));
    }
    if (sql.startsWith("INSERT INTO claim_assignments")) changes.push({ sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 });
  expect(changes).toHaveLength(2);
  expect(changes[0]?.sql).toContain("assigned_at timestamptz");
  expect(changes[0]?.sql).not.toContain("previous_owner_id");
  const rows = changes.flatMap(({ rows }) => rows);
  const ownedClaims = claims.filter(({ owner_id }) => owner_id !== null);
  expect(rows.map(({ claim_id, owner_id }) => [claim_id, owner_id])).toEqual(ownedClaims.map(({ id, owner_id }) => [id, owner_id]));
  // Avery (3) and Morgan (4) own claims in the first company, Taylor (6) and Casey (7) in the second; their managers assign.
  expect(new Set(ownedClaims.map(({ owner_id }) => owner_id))).toEqual(new Set([3, 4, 6, 7]));
  expect(new Set(rows.map(({ assigned_by }) => assigned_by))).toEqual(new Set([1, 2]));
});

test("seeds the deadline settings, the cover and the incident facts, and leaves the deadlines and the version to the database", async () => {
  const inserts = new Map<string, { sql: string; rows: Record<string, unknown>[] }[]>();
  const query: Query = async (sql, values) => {
    const table = /^INSERT INTO (\w+)/.exec(sql)?.[1];
    // The starting points of the history and of the events carry no rows.
    if (table !== undefined && !table.endsWith("_start")) inserts.set(table, [...(inserts.get(table) ?? []), { sql, rows: JSON.parse(String(values?.[0])) }]);
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 12 });
  const [tenants] = inserts.get("tenants") ?? [];
  expect(tenants?.sql).toMatch(/INSERT INTO tenants \(id, name, assign_within_days, decide_within_days\)/);
  expect(tenants?.rows.map(({ assign_within_days, decide_within_days }) => [assign_within_days, decide_within_days])).toEqual([
    [2, 21],
    [null, null],
  ]);
  for (const { sql, rows } of inserts.get("policies") ?? []) {
    expect(sql).toMatch(/INSERT INTO policies \([^)]*cover_limit_cents, deductible_cents\)/);
    for (const row of rows) expect(row.cover_limit_cents).toBeGreaterThan(Number(row.deductible_cents));
  }
  const claims = inserts.get("claims") ?? [];
  expect(claims).toHaveLength(2);
  for (const { sql, rows } of claims) {
    expect(sql).toMatch(/INSERT INTO claims \([^)]*incident_on, incident_place, cause, stage\)/);
    expect(sql).not.toMatch(/assign_by|decide_by|details_version/);
    for (const row of rows) expect([typeof row.incident_on, typeof row.incident_place, typeof row.cause, typeof row.stage]).toEqual(["string", "string", "string", "string"]);
  }
});

test("seeds the conditions with every column, their moment and version included, after the changes of owner", async () => {
  const inserts: { sql: string; rows: Record<string, unknown>[] }[] = [];
  const query: Query = async (sql, values) => {
    if (sql.startsWith("INSERT INTO claim_conditions")) inserts.push({ sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 });
  expect(inserts).toHaveLength(2);
  for (const { sql, rows } of inserts) {
    expect(sql).toMatch(
      /INSERT INTO claim_conditions \(id, tenant_id, claim_id, title, reason, blocking, owner_id, due_on, status, status_note, created_by, created_at, version, template_id, evidence_count\)/,
    );
    expect(sql).toContain("created_at timestamptz");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(Object.keys(row)).toHaveLength(15);
    // No seeded condition has a linked document.
    for (const row of rows) expect(row.evidence_count).toBe(0);
  }
});

test("seeds each organisation's library with every column, before its conditions, which name its own entries", async () => {
  const inserts: { table: string; sql: string; rows: Record<string, unknown>[] }[] = [];
  const query: Query = async (sql, values) => {
    const table = /^INSERT INTO (condition_templates|claim_conditions) /.exec(sql)?.[1];
    if (table !== undefined) inserts.push({ table, sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 3, policiesPerTenant: 30 });
  // The third organisation has no people, so no library and no conditions: nothing is sent for it.
  expect(inserts.map(({ table }) => table)).toEqual(["condition_templates", "claim_conditions", "condition_templates", "claim_conditions"]);
  const [first, , second] = inserts;
  expect(first?.sql).toMatch(/INSERT INTO condition_templates \(id, tenant_id, title, reason, blocking, due_in_days, active, created_at, version\)/);
  expect(first?.rows.map((row) => row.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(second?.rows.map((row) => row.id)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  for (const [library, conditions] of [
    [inserts[0], inserts[1]],
    [inserts[2], inserts[3]],
  ]) {
    const ids = new Set(library?.rows.map((row) => row.id));
    for (const row of conditions?.rows ?? []) expect(ids.has(row.template_id)).toBe(true);
  }
});

test("writes every column of each note, with the note it corrects, and its history row with the hash of its text", async () => {
  const written: { table: string; rows: Record<string, unknown>[] }[] = [];
  await fillDatabase(
    async (sql, values) => {
      const table = /^INSERT INTO (\w+) \(/.exec(sql)?.[1];
      if (table === "claim_notes" || table === "audit_log") written.push({ table, rows: JSON.parse(String(values?.[0])) });
      return { rows: [] };
    },
    { tenants: 2, policiesPerTenant: 30 },
  );
  const notes = written.filter(({ table }) => table === "claim_notes").flatMap(({ rows }) => rows);
  expect(Object.keys(notes[0] ?? {})).toEqual(["id", "tenant_id", "claim_id", "author_id", "body", "corrects_id", "created_at"]);
  expect(notes.filter((note) => note.corrects_id !== null).map((note) => [note.tenant_id, note.corrects_id])).toEqual([
    [1, 1],
    [2, 61],
  ]);
  const rows = written.filter(({ table }) => table === "audit_log").flatMap(({ rows }) => rows);
  const added = rows.filter((row) => row.action === "note.added");
  expect(added).toHaveLength(notes.length);
  for (const row of added) {
    expect(row.entity_type).toBe("note");
    expect(Object.keys(Object(row.new_values))).toEqual(["correctsId", "bodySha256"]);
    expect(JSON.stringify(row)).not.toContain("Made-up");
  }
});
