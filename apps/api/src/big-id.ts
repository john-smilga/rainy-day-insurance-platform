// Ids of bigint columns travel as decimal text, so no JavaScript number ever holds one and loses its last digits.

/** The largest id of a bigint column. */
export const LARGEST_BIG_ID = 9_223_372_036_854_775_807n;

/** Whether this is the decimal text of an id of a bigint column: digits only, no leading zero, from 1 to the largest. */
export function readBigId(value: unknown): value is string {
  // One check, so the number is only made from text that is digits.
  return typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= LARGEST_BIG_ID;
}
