// The command that builds the web app, uploads it and checks that visitors get it, on staging first.
// The page names its commit, so production can refuse code that is older than the live one.
// Everything that reaches outside (programs, network, clock, files) is passed in, so tests can replace it.

import { extname } from "node:path";
import { PublicError, REGION, currentCommit, refuseUncommitted, terraformOutput, waitFor } from "./common.mjs";
import { inEnvironment } from "./environments.mjs";
import { checkHistory, checkPromotion } from "./promotion.mjs";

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

/** S3 refused the page, because it is no longer the one that was compared. */
class PageChangedError extends PublicError {}

/** The public address of a file. A name may hold characters that mean something else in an address. */
const addressOf = (io, file) => `${io.env.site}/${file.split("/").map(encodeURIComponent).join("/")}`;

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

/** On GitHub the name is a setting of the environment, so GitHub needs no access to the Terraform state. */
function bucketName(io) {
  const name = io.onGitHub ? io.webBucket : terraformOutput(io, io.env.bucketOutput);
  if (io.env.bucketName.test(name ?? "")) return name;
  throw new PublicError(
    io.onGitHub
      ? `The GitHub variable WEB_BUCKET does not hold the name of the bucket of ${io.env.name}. See COMMANDS.md.`
      : `Terraform's output ${io.env.bucketOutput} is not the name of the bucket of ${io.env.name}.`,
  );
}

/** The commit a page names in its head. Nothing when it names none, as pages did at first. */
export function commitOfPage(page) {
  // Finds a mark however it is written, so a damaged one is never taken for a page without one.
  const marks = page.match(/<meta\b[^>]*?\bname\s*=\s*["']?commit\b[^>]*>?/gi) ?? [];
  if (marks.length === 0) return undefined;
  const commit = /^<meta name="commit" content="([0-9a-f]{40})"\s*\/?>$/.exec(marks[0])?.[1];
  if (marks.length > 1 || !commit) throw new PublicError("The page does not say clearly which commit it is.");
  return commit;
}

/** Older versions of the AWS program cannot replace a page on a condition, so this asks before anything is uploaded. */
function checkAwsProgram(io) {
  const options = JSON.parse(io.run("aws", ["s3api", "put-object", "--generate-cli-skeleton", "input"]));
  if (!("IfMatch" in options)) {
    throw new PublicError("This AWS CLI is too old to replace the page safely. Update it to the newest version 2.");
  }
}

/** The live page of production with S3's fingerprint of it, or nothing when a person makes the first upload. */
function readLivePage(io, bucket, { mayBeMissing }) {
  const copy = io.temporaryFile();
  try {
    const args = ["s3api", "get-object", "--bucket", bucket, "--key", PAGE, copy];
    const { ETag: etag } = JSON.parse(io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"]));
    if (!etag) throw new PublicError("AWS gave no fingerprint of the live page.");
    return { etag, commit: commitOfPage(io.readBytes(copy).toString("utf8")) };
  } catch (error) {
    if (mayBeMissing && error.message.includes("(NoSuchKey)")) return undefined;
    throw error;
  } finally {
    io.removeTemporaryFile(copy);
  }
}

function upload(io, bucket, file, extra = []) {
  const args = ["s3api", "put-object", "--bucket", bucket, "--key", `${io.env.folder ?? ""}${file}`, "--body", `${DIST}/${file}`];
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
      () => serves(io, addressOf(io, file), file),
      () => `${file} exists already, but the site does not return the same content for it.`,
    );
  }
}

/** Uploads the page. On production only over the page that was compared, so two releases cannot overwrite each other. */
function uploadPage(io, bucket, condition) {
  try {
    upload(io, bucket, PAGE, condition);
  } catch (error) {
    if (!error.message.includes("(PreconditionFailed)")) throw error;
    throw new PageChangedError("The live page changed during this release, so someone else released. Start again.");
  }
}

/** Builds the web app and returns its files, ready to be uploaded. */
function buildFiles(io, commit) {
  io.run("pnpm", ["--filter", "@rainy-day/web", "build"], { show: true, timeoutMs: BUILD_TIMEOUT_MS, env: { COMMIT: commit } });
  const files = io.listFiles(DIST);
  if (!files.includes(PAGE) || !files.some(isAsset)) throw new PublicError(`The build in ${DIST} is not complete.`);
  if (commitOfPage(io.readBytes(`${DIST}/${PAGE}`).toString("utf8")) !== commit) {
    throw new PublicError("The page that was built does not name its commit.");
  }
  // An unknown file type stops the deploy before anything is uploaded.
  files.forEach(contentType);
  return files;
}

/** Waits until visitors get the page, the scripts and the styles of this build. */
async function checkFiles(io, files) {
  const check = (url, file) =>
    waitFor(
      io,
      CHECK_TIMEOUT_MS,
      () => serves(io, url, file),
      () => `The files are uploaded, but ${url} does not return the new build.`,
    );
  await check(`${io.env.site}/`, PAGE);
  for (const file of files.filter((name) => isAsset(name) && [".js", ".css"].includes(extname(name)))) {
    await check(addressOf(io, file), file);
  }
}

/** Builds the web app for a preview and puts it into the folder of that preview. */
export async function deployPreviewWeb(outside, name, bucket, commit) {
  const io = inEnvironment(outside, name);
  const files = buildFiles(io, commit);
  for (const file of uploadOrder(files)) {
    if (isAsset(file)) await uploadAsset(io, bucket, file);
    else upload(io, bucket, file);
  }
  await checkFiles(io, files);
}

/** Builds the web app of the current commit, uploads it and checks it through its public address. */
export async function deployWeb(outside, environment, { withoutStaging = false } = {}) {
  const io = inEnvironment(outside, environment);
  let visitors = `The page of ${environment} was not changed, so visitors still get the version from before.`;
  try {
    refuseUncommitted(io, "the web app");
    const commit = currentCommit(io);
    const shortCommit = commit.slice(0, 12);
    const bucket = bucketName(io);
    let condition = [];
    if (environment === "production") {
      checkPromotion(io, commit, { withoutStaging });
      const live = readLivePage(io, bucket, { mayBeMissing: withoutStaging });
      if (live?.commit) checkHistory(io, live.commit, commit);
      if (live) checkAwsProgram(io);
      condition = live ? ["--if-match", live.etag] : ["--if-none-match", "*"];
    } else if (io.onGitHub) io.handOver({ commit });

    const files = buildFiles(io, commit);

    // Nothing is deleted: a page that was opened before still needs the older assets.
    for (const file of uploadOrder(files)) {
      if (file === PAGE) visitors = `It is unknown whether the page of ${environment} was uploaded, so visitors may get either version.`;
      if (isAsset(file)) await uploadAsset(io, bucket, file);
      else if (file === PAGE) uploadPage(io, bucket, condition);
      else upload(io, bucket, file);
    }
    visitors = `The new page of ${environment} is uploaded, so visitors may already get the new version.`;
    io.log(`Uploaded the build of ${shortCommit} to ${environment}. Checking ${io.env.site}`);

    await checkFiles(io, files);
    io.log(`The web app is live on ${environment}: ${io.env.site} with commit ${shortCommit}.`);
  } catch (error) {
    const conflict = `This release did not replace the page of ${environment}, but another one did. Check which version is live.`;
    io.log(error instanceof PageChangedError ? conflict : visitors);
    throw error;
  }
}
