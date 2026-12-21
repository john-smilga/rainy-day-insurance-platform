import { expect, test } from "vitest";
import { detectType } from "./file-type.js";

const bytes = (...values: number[]) => Buffer.from(values);

test.each([
  ["a PDF", Buffer.from("%PDF-1.7\nmade up\n%%EOF"), "application/pdf"],
  ["a JPEG", bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10), "image/jpeg"],
  ["a PNG", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00), "image/png"],
  ["a text file named like a PDF", Buffer.from("Made-up notes about a wet floor"), undefined],
  ["an empty file", Buffer.alloc(0), undefined],
  ["the start of a PNG only", bytes(0x89, 0x50, 0x4e, 0x47), undefined],
  ["a GIF", Buffer.from("GIF89a"), undefined],
])("knows %s by its first bytes", (_name, file, type) => {
  expect(detectType(file)).toBe(type);
});
