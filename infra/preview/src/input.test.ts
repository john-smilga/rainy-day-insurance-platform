import { expect, test } from "vitest";
import { example } from "./example.js";
import { checkStack, readInput } from "./input.js";

const read = (change: object) => readInput(JSON.stringify({ ...example, ...change }));

test("reads a complete input", () => {
  expect(read({})).toEqual(example);
});

test.each([0, -1, 1.5, "25", 50_000, null])("refuses the number %j", (number) => {
  expect(() => read({ number })).toThrow("number of a pull request");
});

test("refuses more than one container, no image and unfinished settings", () => {
  expect(() => read({ containers: 2 })).toThrow("no or one container");
  expect(() => read({ image: "" })).toThrow("no image");
  expect(() => read({ settings: undefined })).toThrow("missing");
  expect(() => read({ settings: { ...example.settings, vpcId: undefined } })).toThrow("no vpcId");
  expect(() => read({ settings: { ...example.settings, subnetIds: [] } })).toThrow("no subnetIds");
  expect(() => read({ settings: { ...example.settings, container: { name: "api" } } })).toThrow("no container");
});

test("never repeats what it was given", () => {
  expect(() => readInput("made-up value")).toThrow(/^PREVIEW_INPUT is not JSON\.$/);
  expect(() => readInput(undefined)).toThrow("not JSON");
});

test("a stack holds only the preview it is named after", () => {
  expect(() => checkStack("pr-25", example)).not.toThrow();
  expect(() => checkStack("pr-26", example)).toThrow("does not belong");
});
