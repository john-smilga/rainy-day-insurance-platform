/** The kinds of file a claim accepts, by what their first bytes say. */
export type UploadedType = "application/pdf" | "image/jpeg" | "image/png";

const SIGNATURES: [UploadedType, number[]][] = [
  // "%PDF-"
  ["application/pdf", [0x25, 0x50, 0x44, 0x46, 0x2d]],
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
];

/** The real type of a file. Its name and the type the browser sent count for nothing. */
export function detectType(bytes: Uint8Array): UploadedType | undefined {
  return SIGNATURES.find(([, signature]) => signature.length <= bytes.length && signature.every((byte, index) => bytes[index] === byte))?.[0];
}
