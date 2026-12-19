import assert from "node:assert/strict";
import { test } from "node:test";
import { deployWeb } from "./web.mjs";

const SITE = "https://rainydayplatform.com";
const COMMIT = "bbbbbbbbbbbb";
const GITHUB_BUCKET = `rainy-day-insurance-platform-web-${"0".repeat(26)}`;
const BUILD = {
  "index.html": "<p>new</p>",
  "logo.svg": "<svg/>",
  "assets/index-aaa.js": "start()",
  "assets/runtime-bbb.js": "runtime()",
  "assets/index-ccc.css": "p{}",
};
const TYPES = { png: "image/png", html: "text/html", svg: "image/svg+xml", js: "text/javascript", css: "text/css" };

/** Fake programs and a fake site that serves what was uploaded. */
function fakeIo({ build = BUILD, status = "", existing = [], failOn = () => false, respond = () => undefined } = {}) {
  let clock = 0;
  const io = {
    calls: [],
    lines: [],
    onGitHub: false,
    run(program, args) {
      io.calls.push([program, ...args]);
      if (failOn(program, args)) throw new Error("made-up failure");
      if (program === "git") return args[0] === "status" ? status : COMMIT;
      if (program === "terraform") return "made-up-bucket";
      if (args.includes("--if-none-match") && existing.includes(args[args.indexOf("--key") + 1])) {
        throw new Error("An error occurred (PreconditionFailed) when calling the PutObject operation");
      }
      return "";
    },
    listFiles: () => Object.keys(build),
    readBytes: (path) => Buffer.from(build[path.replace("apps/web/dist/", "")]),
    async fetch(url) {
      const file = decodeURIComponent(new URL(url).pathname.slice(1)) || "index.html";
      const answer = { status: 200, type: TYPES[file.split(".").at(-1)], body: build[file], ...respond(file, clock) };
      return new Response(answer.body, { status: answer.status, headers: { "content-type": answer.type } });
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: (line) => io.lines.push(line),
  };
  return io;
}

const option = (call, name) => call[call.indexOf(name) + 1];
const uploads = (io) => io.calls.filter((call) => call.includes("put-object"));
const uploaded = (io) => uploads(io).map((call) => option(call, "--key"));

test("uploads assets first and the page last, then checks the site", async () => {
  const io = fakeIo();
  await deployWeb(io);
  assert.deepEqual(uploaded(io), [
    "assets/index-aaa.js",
    "assets/runtime-bbb.js",
    "assets/index-ccc.css",
    "logo.svg",
    "index.html",
  ]);
  assert.equal(io.lines.at(-1), `The web app is live: ${SITE} with commit ${COMMIT}.`);
});

test("keeps assets for a year and asks for everything else every time", async () => {
  const io = fakeIo();
  await deployWeb(io);
  for (const call of uploads(io)) {
    const asset = option(call, "--key").startsWith("assets/");
    assert.equal(option(call, "--cache-control"), asset ? "public, max-age=31536000, immutable" : "no-cache");
    assert.equal(option(call, "--bucket"), "made-up-bucket");
  }
  assert.equal(option(uploads(io)[0], "--content-type"), "text/javascript");
  assert.equal(option(uploads(io).at(-1), "--content-type"), "text/html; charset=utf-8");
});

test("only writes files: nothing is listed or deleted", async () => {
  const io = fakeIo();
  await deployWeb(io);
  const aws = io.calls.filter(([program]) => program === "aws");
  assert.ok(aws.every(([, service, action]) => service === "s3api" && action === "put-object"));
});

test("stops when there are uncommitted changes", async () => {
  const io = fakeIo({ status: " M apps/web/src/App.tsx" });
  await assert.rejects(deployWeb(io), /uncommitted changes/);
  assert.equal(io.calls.length, 1);
});

test("never replaces an asset, and replaces everything else", async () => {
  const io = fakeIo();
  await deployWeb(io);
  for (const call of uploads(io)) {
    const asset = option(call, "--key").startsWith("assets/");
    assert.equal(call.includes("--if-none-match"), asset);
    if (asset) assert.equal(option(call, "--if-none-match"), "*");
  }
});

test("goes on when an asset exists with the same content", async () => {
  const io = fakeIo({ existing: ["assets/index-aaa.js"] });
  await deployWeb(io);
  assert.equal(uploaded(io).at(-1), "index.html");
});

test("leaves the page alone when an asset exists with other content", async () => {
  const io = fakeIo({
    existing: ["assets/index-aaa.js"],
    respond: (file) => (file === "assets/index-aaa.js" ? { body: "other()" } : {}),
  });
  await assert.rejects(deployWeb(io), /exists already/);
  assert.ok(!uploaded(io).includes("index.html"));
  assert.match(io.lines.at(-1), /version from before/);
});

test("compares an existing asset byte by byte, not as text", async () => {
  // Read as text, both first bytes become the same replacement character.
  const build = { ...BUILD, "assets/photo-ddd.png": Buffer.from([0xff, 1]) };
  const served = (body) => (file) => (file === "assets/photo-ddd.png" ? { body } : {});
  const existing = ["assets/photo-ddd.png"];

  const other = fakeIo({ build, existing, respond: served(Buffer.from([0xfe, 1])) });
  await assert.rejects(deployWeb(other), /exists already/);
  assert.ok(!uploaded(other).includes("index.html"));

  await deployWeb(fakeIo({ build, existing }));
});

test("finds an existing asset whose name holds special characters", async () => {
  const build = { ...BUILD, "assets/plan#1 50%-fff.png": "picture" };
  await deployWeb(fakeIo({ build, existing: ["assets/plan#1 50%-fff.png"] }));
});

test("an existing file that starts with a byte-order mark matches itself", async () => {
  const build = { ...BUILD, "assets/icon-eee.svg": "\uFEFF<svg/>" };
  await deployWeb(fakeIo({ build, existing: ["assets/icon-eee.svg"] }));
});

test("on GitHub the bucket comes from the setting, and Terraform is not asked", async () => {
  const io = fakeIo();
  io.onGitHub = true;
  io.webBucket = GITHUB_BUCKET;
  await deployWeb(io);
  assert.ok(uploads(io).every((call) => option(call, "--bucket") === GITHUB_BUCKET));
  assert.ok(io.calls.every(([program]) => program !== "terraform"));
});

test("on GitHub a missing or wrong bucket name stops before the build", async () => {
  for (const name of [undefined, "", "made-up-bucket", `${GITHUB_BUCKET}\n`, `x${GITHUB_BUCKET}`]) {
    const io = fakeIo();
    io.onGitHub = true;
    io.webBucket = name;
    await assert.rejects(deployWeb(io), /WEB_BUCKET/);
    assert.ok(io.calls.every(([program]) => program === "git"));
    assert.match(io.lines.at(-1), /version from before/);
  }
});

test("a failure says which version visitors get", async () => {
  const page = (_program, args) => args.includes("index.html");
  for (const [options, message] of [
    [{ failOn: (program) => program === "pnpm" }, /version from before/],
    [{ failOn: (_program, args) => args.includes("logo.svg") }, /version from before/],
    [{ failOn: page }, /unknown whether the page was uploaded/],
    [{ respond: () => ({ status: 503 }) }, /may already get the new version/],
  ]) {
    const io = fakeIo(options);
    await assert.rejects(deployWeb(io));
    assert.match(io.lines.at(-1), message);
  }
});

test("uploads nothing when the build fails", async () => {
  const io = fakeIo({ failOn: (program) => program === "pnpm" });
  await assert.rejects(deployWeb(io), /made-up failure/);
  assert.deepEqual(uploaded(io), []);
});

test("uploads nothing when the build is not complete or has an unknown file type", async () => {
  const { "index.html": _page, ...noPage } = BUILD;
  for (const [build, message] of [
    [noPage, /not complete/],
    [{ "index.html": "" }, /not complete/],
    [{ ...BUILD, "file.xyz": "" }, /file\.xyz/],
  ]) {
    const io = fakeIo({ build });
    await assert.rejects(deployWeb(io), message);
    assert.deepEqual(uploaded(io), []);
  }
});

test("leaves the page alone when an asset fails to upload", async () => {
  const io = fakeIo({ failOn: (_program, args) => args.includes("assets/runtime-bbb.js") });
  await assert.rejects(deployWeb(io), /made-up failure/);
  assert.ok(!uploaded(io).includes("index.html"));
});

test("waits while the site still returns the old page", async () => {
  const io = fakeIo({ respond: (file, clock) => (file === "index.html" && clock < 20_000 ? { body: "<p>old</p>" } : {}) });
  await deployWeb(io);
  assert.equal(io.now(), 20_000);
});

for (const [name, file, answer] of [
  ["the old page stays", "index.html", { body: "<p>old</p>" }],
  ["a script is missing", "assets/runtime-bbb.js", { status: 403 }],
  ["a stylesheet is missing", "assets/index-ccc.css", { status: 403 }],
  ["a script has the wrong type", "assets/index-aaa.js", { type: "text/html" }],
  ["a script has other content", "assets/index-aaa.js", { body: "other()" }],
]) {
  test(`fails when ${name}`, async () => {
    const io = fakeIo({ respond: (requested) => (requested === file ? answer : {}) });
    await assert.rejects(deployWeb(io), /does not return the new build/);
  });
}

test("builds nothing when Terraform cannot read the bucket name", async () => {
  const io = fakeIo({ failOn: (program) => program === "terraform" });
  await assert.rejects(deployWeb(io), /web_bucket[\s\S]*AWS sign-in/);
  assert.ok(io.calls.every(([program]) => program !== "pnpm"));
  assert.deepEqual(uploaded(io), []);
});
