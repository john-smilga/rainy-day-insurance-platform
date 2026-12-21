import { z } from "zod";
import { audited } from "./audit.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";
import { currentRequestId } from "./log.js";
import type { ClaimNote, NoteStore } from "./notes.js";

const MOMENT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

// Every read names the organisation and the claim, and the people and the corrected note are looked up inside the same
// organisation and claim. Whether a later note corrects this one is asked of the same claim.
const SELECT = `
  SELECT claim_notes.id, claim_notes.claim_id AS "claimId", claim_notes.body, claim_notes.author_id AS "authorId", authors.name AS author,
    to_char(claim_notes.created_at AT TIME ZONE 'UTC', ${MOMENT}) AS "createdAt",
    CASE WHEN corrected_notes.id IS NULL THEN NULL ELSE json_build_object(
      'id', corrected_notes.id, 'author', corrected_authors.name, 'createdAt', to_char(corrected_notes.created_at AT TIME ZONE 'UTC', ${MOMENT})
    ) END AS corrects,
    EXISTS (
      SELECT 1 FROM claim_notes AS later
      WHERE later.tenant_id = claim_notes.tenant_id AND later.claim_id = claim_notes.claim_id AND later.corrects_id = claim_notes.id
    ) AS corrected
  FROM claim_notes
  LEFT JOIN people AS authors ON authors.tenant_id = claim_notes.tenant_id AND authors.id = claim_notes.author_id
  LEFT JOIN claim_notes AS corrected_notes ON corrected_notes.tenant_id = claim_notes.tenant_id AND corrected_notes.claim_id = claim_notes.claim_id
    AND corrected_notes.id = claim_notes.corrects_id
  LEFT JOIN people AS corrected_authors ON corrected_authors.tenant_id = corrected_notes.tenant_id AND corrected_authors.id = corrected_notes.author_id
`;

const LIST = `${SELECT}
  WHERE claim_notes.tenant_id = $1 AND claim_notes.claim_id = $2 AND ($3::int IS NULL OR claim_notes.id < $3::int)
  ORDER BY claim_notes.id DESC
  LIMIT $4
`;

const FIND = `${SELECT}
  WHERE claim_notes.tenant_id = $1 AND claim_notes.claim_id = $2 AND claim_notes.id = $3
`;

// One statement: the claim, the author and the corrected note are all looked up inside the organisation and the claim,
// and only the five columns the API's user may write are named. The id and the moment are the database's, and its
// trigger records the note without its text; this statement writes no history.
const ADD = `
  INSERT INTO claim_notes (tenant_id, claim_id, author_id, body, corrects_id)
  SELECT claims.tenant_id, claims.id, authors.id, $3::text, $4::int
  FROM claims
  JOIN people AS authors ON authors.tenant_id = claims.tenant_id AND authors.email = $5 AND authors.role = ANY($6::text[])
  WHERE claims.tenant_id = $1 AND claims.id = $2
    AND ($4::int IS NULL OR EXISTS (SELECT 1 FROM claim_notes AS earlier WHERE earlier.tenant_id = $1 AND earlier.claim_id = $2 AND earlier.id = $4::int))
  RETURNING claim_notes.id
`;

const correctedRow = z.object({ id: z.int(), author: z.string().nullable(), createdAt: z.string() });

const noteRow = z.object({
  id: z.int(),
  claimId: z.int(),
  body: z.string(),
  authorId: z.int(),
  author: z.string().nullable(),
  createdAt: z.string(),
  corrects: correctedRow.nullable(),
  corrected: z.boolean(),
});

const readRows = (rows: unknown[]): ClaimNote[] => rows.map((row) => noteRow.parse(row));

/**
 * The notes in the database. A row of another shape fails, which answers 503 as any database fault does. An add runs
 * in a transaction of its own, which tells the trigger who writes and in which request, and reads its answer on the
 * same connection.
 */
export function createNoteStore(query: Query, transaction: Transaction, requestId: () => string | undefined = currentRequestId): NoteStore {
  return {
    async list(organisationId, claimId, beforeId, limit) {
      const { rows } = await query(LIST, [organisationId, claimId, beforeId, limit]);
      return readRows(rows);
    },
    async find(organisationId, claimId, noteId) {
      const { rows } = await query(FIND, [organisationId, claimId, noteId]);
      return readRows(rows)[0];
    },
    add(organisationId, claimId, { body, correctsId }, authorEmail, roles, actor) {
      // Trimmed and in lower case, as the lookup of the membership reads it, so both find the same person.
      const values = [organisationId, claimId, body, correctsId, authorEmail.trim().toLowerCase(), roles];
      return audited(transaction, actor, requestId(), async (inside) => {
        const { rows } = await inside(ADD, values);
        const written = z.array(z.object({ id: z.int() })).parse(rows)[0];
        if (written === undefined) return undefined;
        const { rows: fresh } = await inside(FIND, [organisationId, claimId, written.id]);
        return readRows(fresh)[0];
      });
    },
  };
}
