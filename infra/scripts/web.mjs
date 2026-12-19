// The command that builds the web app, uploads it and checks that visitors get it.
// Everything that reaches outside (programs, network, clock, files) is passed in, so tests can replace it.

import { extname } from "node:path";
import { REGION, refuseUncommitted, terraformOutput, waitFor } from "./common.mjs";

const DIST = "apps/web/dist";
const PAGE = "index.html";
const BUILD_TIMEOUT_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 60_000;

// Files under assets have a hash in their name, so their content never changes.
const KEEP_FOR_A_YEAR = "public, max-age=31536000, immutable";
const ASK_EVERY_TIME = "no-cache";

const CONTENT_TYPES = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const isAsset = (file) => file.startsWith("assets/");

function contentType(file) {
  const type = CONTENT_TYPES[extname(file)];
  if (!type) throw new Error(`No content type is known for ${file}. Add it to infra/scripts/web.mjs.`);
  return type;
}

/** Assets first and the page last, so the page never names a file that is not there yet. */
function uploadOrder(files) {
  const others = files.filter((file) => !isAsset(file) && file !== PAGE);
  return [...files.filter(isAsset), ...others, PAGE];
}

function upload(io, bucket, file) {
  const args = ["s3api", "put-object", "--bucket", bucket, "--key", file, "--body", `${DIST}/${file}`];
  const headers = ["--content-type", contentType(file), "--cache-control", isAsset(file) ? KEEP_FOR_A_YEAR : ASK_EVERY_TIME];
  io.run("aws", [...args, ...headers, "--region", REGION, "--no-cli-pager"]);
}

/** Whether the address returns exactly this file of the build, with the right type. */
async function serves(io, url, file) {
  try {
    const response = await io.fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    const type = (response.headers.get("content-type") ?? "").split(";")[0];
    if (response.status !== 200 || type !== contentType(file).split(";")[0]) return false;
    return (await response.text()) === io.readText(`${DIST}/${file}`);
  } catch {
    // Not reachable yet.
    return false;
  }
}

/** Builds the web app of the current commit, uploads it and checks it through its public address. */
export async function deployWeb(io) {
  refuseUncommitted(io, "the web app");
  const bucket = terraformOutput(io, "web_bucket");
  const site = terraformOutput(io, "web_url");

  io.run("pnpm", ["--filter", "@rainy-day/web", "build"], { show: true, timeoutMs: BUILD_TIMEOUT_MS });
  const files = io.listFiles(DIST);
  if (!files.includes(PAGE) || !files.some(isAsset)) throw new Error(`The build in ${DIST} is not complete.`);
  // An unknown file type stops the deploy before anything is uploaded.
  files.forEach(contentType);

  // Nothing is deleted: a page that was opened before still needs the older assets.
  for (const file of uploadOrder(files)) upload(io, bucket, file);
  io.log(`Uploaded ${files.length} files. Checking ${site}`);

  const check = (url, file) =>
    waitFor(
      io,
      CHECK_TIMEOUT_MS,
      () => serves(io, url, file),
      () => `The files are uploaded, but ${url} does not return the new build.`,
    );
  await check(`${site}/`, PAGE);
  for (const file of files.filter((name) => isAsset(name) && [".js", ".css"].includes(extname(name)))) {
    await check(`${site}/${file}`, file);
  }
  io.log(`The web app is live: ${site}`);
}
