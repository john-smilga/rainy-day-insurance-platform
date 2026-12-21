import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";

const WEB = fileURLToPath(new URL("..", import.meta.url));

let server: ViteDevServer;
let folder: string;
let base: string;

beforeAll(async () => {
  // Inside the workspace, which Vite would serve, and removed again afterwards.
  folder = await mkdtemp(join(WEB, ".vite-files-check-"));
  await mkdir(join(folder, ".documents"));
  await writeFile(join(folder, ".documents", "made-up.txt"), "A made-up upload");
  await writeFile(join(folder, "made-up-open.txt"), "A made-up open file");
  server = await createServer({ configFile: join(WEB, "vite.config.ts"), root: WEB, logLevel: "silent", server: { port: 0, host: "127.0.0.1" } });
  await server.listen();
  const address = server.httpServer?.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
}, 30_000);

afterAll(async () => {
  await server?.close();
  await rm(folder, { recursive: true, force: true });
});

it("the dev server refuses the API's local uploads, and still serves other files of the workspace", async () => {
  const open = await fetch(`${base}/@fs${pathToFileURL(join(folder, "made-up-open.txt")).pathname}`);
  expect(open.status).toBe(200);
  const upload = await fetch(`${base}/@fs${pathToFileURL(join(folder, ".documents", "made-up.txt")).pathname}`);
  expect(upload.status).toBe(403);
  expect(await upload.text()).not.toContain("A made-up upload");
});
