import { expect, test } from "vitest";
import { LARGEST_BIG_ID, readBigId } from "./big-id.js";

test("takes the decimal text of every id of a bigint column, from 1 to the largest", () => {
  expect(LARGEST_BIG_ID).toBe(9_223_372_036_854_775_807n);
  for (const id of ["1", "42", "1234567890123456789", "9223372036854775807"]) expect(readBigId(id)).toBe(true);
});

test.each([
  ["one above the largest", "9223372036854775808"],
  ["of 20 digits", "12345678901234567890"],
  ["zero", "0"],
  ["with a leading zero", "042"],
  ["negative", "-1"],
  ["with a sign", "+1"],
  ["with spaces", " 1"],
  ["with a fraction", "1.5"],
  ["empty", ""],
  ["a number", 42],
  ["a big number", 9_223_372_036_854_775_807n],
  ["nothing", null],
])("refuses an id %s", (_name, value) => {
  expect(readBigId(value)).toBe(false);
});
