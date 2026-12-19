// The command that builds the web app, uploads it and checks that visitors get it.
// Everything that reaches outside (programs, network, clock, files) is passed in, so tests can replace it.

import { extname } from "node:path";
import { PublicError, REGION, refuseUncommitted, terraformOutput, waitFor } from "./common.mjs";

const SITE = "https://rainydayplatform.com";
// The beginning comes from infra/web.tf, and AWS's Terraform provider adds the ending.
const BUCKET_NAME = /^rainy-day-insurance-platform-web-[0-9a-f]{26}$/;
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

/** The public address of a file. A name may hold characters that mean something else in an address. */
const addressOf = (file) => `${SITE}/${file.split("/").map(encodeURIComponent).join("/")}`;

const isAsset = (file) => file.startsWith("assets/");

function contentType(file) {
  const type = CONTENT_TYPES[extname(file)];
  if (!type) throw new PublicError(`No content type is known for ${file}. Add it to infra/scripts/web.mjs.`);
  return type;
}

/** Assets first and the page last, so the page never names a file that is not there yet. */
function uploadOrder(files) {
  const others = files.filter((file) => !isAsset(file) && file !== PAGE);
  return [...files.filter(isAsset), ...others, PAGE];
}

/** On GitHub the name is a setting of the repository, so GitHub needs no access to the Terraform state. */
function bucketName(io) {
  if (!io.onGitHub) return terraformOutput(io, "web_bucket");
  if (!BUCKET_NAME.test(io.webBucket ?? "")) {
    throw new PublicError("The GitHub variable WEB_BUCKET does not hold the name of the web app's bucket. See COMMANDS.md.");
  }
  return io.webBucket;
}

function upload(io, bucket, file, extra = []) {
  const args = ["s3api", "put-object", "--bucket", bucket, "--key", file, "--body", `${DIST}/${file}`];
  const headers = ["--content-type", contentType(file), "--cache-control", isAsset(file) ? KEEP_FOR_A_YEAR : ASK_EVERY_TIME];
  io.run("aws", [...args, ...headers, ...extra, "--region", REGION, "--no-cli-pager"]);
}

/** Whether the address returns exactly this file of the build, with the right type. */
async function serves(io, url, file) {
  try {
    const response = await io.fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    const type = (response.headers.get("content-type") ?? "").split(";")[0];
    if (response.status !== 200 || type !== contentType(file).split(";")[0]) return false;
    return Buffer.from(await response.arrayBuffer()).equals(io.readBytes(`${DIST}/${file}`));
  } catch {
    // Not reachable yet.
    return false;
  }
}

/** Uploads an asset, but never over one that exists: open pages may use it. */
async function uploadAsset(io, bucket, file) {
  try {
    upload(io, bucket, file, ["--if-none-match", "*"]);
  } catch (error) {
    if (!error.message.includes("(PreconditionFailed)")) throw error;
    await waitFor(
      io,
      CHECK_TIMEOUT_MS,
      () => serves(io, addressOf(file), file),
      () => `${file} exists already, but the site does not return the same content for it.`,
    );
  }
}

/** Builds the web app of the current commit, uploads it and checks it through its public address. */
export async function deployWeb(io) {
  let visitors = "The page was not changed, so visitors still get the version from before.";
  try {
    refuseUncommitted(io, "the web app");
    const commit = io.run("git", ["rev-parse", "--short=12", "HEAD"]).slice(0, 12);
    const bucket = bucketName(io);

    io.run("pnpm", ["--filter", "@rainy-day/web", "build"], { show: true, timeoutMs: BUILD_TIMEOUT_MS });
    const files = io.listFiles(DIST);
    if (!files.includes(PAGE) || !files.some(isAsset)) throw new PublicError(`The build in ${DIST} is not complete.`);
    // An unknown file type stops the deploy before anything is uploaded.
    files.forEach(contentType);

    // Nothing is deleted: a page that was opened before still needs the older assets.
    for (const file of uploadOrder(files)) {
      if (file === PAGE) visitors = "It is unknown whether the page was uploaded, so visitors may get either version.";
      if (isAsset(file)) await uploadAsset(io, bucket, file);
      else upload(io, bucket, file);
    }
    visitors = "The new page is uploaded, so visitors may already get the new version.";
    io.log(`Uploaded the build of ${commit}. Checking ${SITE}`);

    const check = (url, file) =>
      waitFor(
        io,
        CHECK_TIMEOUT_MS,
        () => serves(io, url, file),
        () => `The files are uploaded, but ${url} does not return the new build.`,
      );
    await check(`${SITE}/`, PAGE);
    for (const file of files.filter((name) => isAsset(name) && [".js", ".css"].includes(extname(name)))) {
      await check(addressOf(file), file);
    }
    io.log(`The web app is live: ${SITE} with commit ${commit}.`);
  } catch (error) {
    io.log(visitors);
    throw error;
  }
}
