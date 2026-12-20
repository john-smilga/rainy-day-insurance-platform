import assert from "node:assert/strict";
import { test } from "node:test";
import { commitOfPage, deployWeb as deployTo } from "./web.mjs";

const SITES = { staging: "https://staging.rainydayplatform.com", production: "https://rainydayplatform.com" };
const BUCKETS = { staging: `rainy-day-web-staging-${"0".repeat(26)}`, production: `rainy-day-insurance-platform-web-${"0".repeat(26)}` };
const full = (short) => short.padEnd(40, "0");
const COMMIT = "bbbbbbbbbbbb";
const OLD = "aaaaaaaaaaaa";
const mark = (commit) => `<meta name="commit" content="${full(commit)}">`;
const BUILD = {
  "index.html": `${mark(COMMIT)}<p>new</p>`,
  "logo.svg": "<svg/>",
  "assets/index-aaa.js": "start()",
  "assets/runtime-bbb.js": "runtime()",
  "assets/index-ccc.css": "p{}",
};
const TYPES = { png: "image/png", html: "text/html", svg: "image/svg+xml", js: "text/javascript", css: "text/css" };

const deployWeb = (io, options) => deployTo(io, io.environment, options);

/** Fake programs and a fake site that serves what was uploaded. The live page of production is of an older commit. */
function fakeIo({
  build = BUILD,
  status = "",
  existing = [],
  failOn = () => false,
  respond = () => undefined,
  environment = "staging",
  live = `${mark(OLD)}<p>old</p>`,
  contains = () => true,
  knowsIfMatch = true,
} = {}) {
  let clock = 0;
  const io = {
    environment,
    live,
    calls: [],
    lines: [],
    onGitHub: false,
    attempt: "1",
    staging: { commit: full(COMMIT), attempt: "1" },
    webBucket: BUCKETS[environment],
    handOver: (values) => {
      io.handedOver = values;
    },
    temporaryFile: () => "made-up-copy",
    removed: [],
    removeTemporaryFile: (path) => io.removed.push(path),
    run(program, args, options = {}) {
      io.calls.push([program, ...args]);
      if (failOn(program, args)) throw new Error("made-up failure");
      if (program === "git" && args[0] === "merge-base") {
        if (contains(args[2])) return "";
        throw new Error("git merge-base failed.");
      }
      if (program === "git" && args[0] === "ls-remote") return `${full(COMMIT)}\trefs/heads/main`;
      if (program === "git" && args.includes("--abbrev-ref")) return "main";
      if (program === "git") return args[0] === "status" ? status : full(COMMIT);
      if (program === "pnpm") assert.deepEqual(options.env, { COMMIT: full(COMMIT) });
      if (program === "terraform") return args.at(-1) === "web_bucket_staging" ? BUCKETS.staging : BUCKETS.production;
      if (args.includes("--generate-cli-skeleton")) return JSON.stringify(knowsIfMatch ? { IfMatch: "", IfNoneMatch: "" } : { IfNoneMatch: "" });
      if (args[1] === "get-object") {
        if (io.live === undefined) throw new Error("An error occurred (NoSuchKey) when calling the GetObject operation");
        return JSON.stringify({ ETag: `"tag of ${io.live}"` });
      }
      if (args.includes("--if-match") && args[args.indexOf("--if-match") + 1] !== `"tag of ${io.live}"`) {
        throw new Error("An error occurred (PreconditionFailed) when calling the PutObject operation");
      }
      if (args.includes("--if-none-match") && existing.includes(args[args.indexOf("--key") + 1])) {
        throw new Error("An error occurred (PreconditionFailed) when calling the PutObject operation");
      }
      return "";
    },
    listFiles: () => Object.keys(build),
    readBytes: (path) => Buffer.from(path === "made-up-copy" ? io.live : build[path.replace("apps/web/dist/", "")]),
    async fetch(url) {
      assert.equal(new URL(url).origin, SITES[environment]);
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
const uploads = (io) => io.calls.filter((call) => call.includes("put-object") && call.includes("--key"));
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
  assert.equal(io.lines.at(-1), `The web app is live on staging: ${SITES.staging} with commit ${COMMIT}.`);
});

test("keeps assets for a year and asks for everything else every time", async () => {
  const io = fakeIo();
  await deployWeb(io);
  for (const call of uploads(io)) {
    const asset = option(call, "--key").startsWith("assets/");
    assert.equal(option(call, "--cache-control"), asset ? "public, max-age=31536000, immutable" : "no-cache");
    assert.equal(option(call, "--bucket"), BUCKETS.staging);
  }
  assert.equal(option(uploads(io)[0], "--content-type"), "text/javascript");
  assert.equal(option(uploads(io).at(-1), "--content-type"), "text/html; charset=utf-8");
});

test("only writes files, and on production reads the page: nothing is listed or deleted", async () => {
  for (const [environment, reads] of [["staging", []], ["production", ["get-object"]]]) {
    const io = fakeIo({ environment });
    io.onGitHub = true;
    await deployWeb(io);
    const actions = io.calls.filter(([program]) => program === "aws").map(([, service, action]) => `${service} ${action}`);
    assert.deepEqual([...new Set(actions)], [...reads, "put-object"].map((action) => `s3api ${action}`));
    assert.ok(io.calls.filter((call) => call.includes("get-object")).every((call) => option(call, "--key") === "index.html"));
  }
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
  for (const environment of ["staging", "production"]) {
    const io = fakeIo({ environment });
    io.onGitHub = true;
    await deployWeb(io);
    assert.ok(uploads(io).every((call) => option(call, "--bucket") === BUCKETS[environment]));
    assert.ok(io.calls.every(([program]) => program !== "terraform"));
  }
});

test("a missing bucket name, or the one of the other environment, stops before the build", async () => {
  for (const [environment, other] of [["staging", "production"], ["production", "staging"]]) {
    for (const name of [undefined, "", "made-up-bucket", `${BUCKETS[environment]}\n`, `x${BUCKETS[environment]}`, BUCKETS[other]]) {
      const io = fakeIo({ environment });
      io.onGitHub = true;
      io.webBucket = name;
      await assert.rejects(deployWeb(io), /WEB_BUCKET/);
      assert.ok(io.calls.every(([program]) => program === "git"));
      assert.match(io.lines.at(-1), new RegExp(`page of ${environment} was not changed.*version from before`));
    }
  }
  const io = fakeIo();
  const run = io.run;
  io.run = (program, args, options) => (program === "terraform" ? BUCKETS.production : run(program, args, options));
  await assert.rejects(deployWeb(io), /not the name of the bucket of staging/);
  assert.deepEqual(uploaded(io), []);
});

/** Production on GitHub, after staging has passed on what it tested. */
function afterApproval(options = {}) {
  const io = fakeIo({ environment: "production", ...options });
  io.onGitHub = true;
  return io;
}

test("production replaces exactly the page it compared", async () => {
  const io = afterApproval();
  await deployWeb(io);
  const page = uploads(io).at(-1);
  assert.equal(option(page, "--key"), "index.html");
  assert.equal(option(page, "--if-match"), `"tag of ${io.live}"`);
  assert.match(io.lines.at(-1), /live on production: https:\/\/rainydayplatform\.com/);
});

test("a page that changes during the release stays", async () => {
  const io = afterApproval();
  const run = io.run;
  io.run = (program, args, options) => {
    if (program === "pnpm") io.live = "<p>someone else's</p>";
    return run(program, args, options);
  };
  await assert.rejects(deployWeb(io), /someone else released/);
  assert.match(io.lines.at(-1), /did not replace the page of production, but another one did/);
});

test("an AWS program that cannot replace the page safely stops before the build", async () => {
  const io = fakeIo({ environment: "production", knowsIfMatch: false });
  await assert.rejects(deployWeb(io, { withoutStaging: true }), /AWS CLI is too old/);
  assert.ok(io.calls.every(([program]) => program !== "pnpm"));
  assert.deepEqual(uploaded(io), []);
});

test("the copy of the live page is always removed", async () => {
  for (const options of [{}, { live: mark(OLD) + mark(OLD) }, { failOn: (_program, args) => args.includes("get-object") }]) {
    const io = afterApproval(options);
    await deployWeb(io).catch(() => {});
    assert.deepEqual(io.removed, ["made-up-copy"]);
  }
});

test("production refuses code that does not contain the live commit, before the build", async () => {
  const io = afterApproval({ contains: (live) => live !== full(OLD) });
  await assert.rejects(deployWeb(io), /does not contain the live commit a+/);
  assert.ok(io.calls.every(([program]) => program !== "pnpm"));
  assert.deepEqual(uploaded(io), []);
});

test("a live page from before the mark is accepted, an unclear one or none is not", async () => {
  await deployWeb(afterApproval({ live: "<p>old</p>" }));
  for (const live of [mark(OLD) + mark(COMMIT), '<meta name="commit" content="made-up-private">', '<meta content="x" name="commit">',
    `<meta name='commit' content='${full(COMMIT)}'>`,
    `<meta name = "commit" content="${full(COMMIT)}">`,
    `<META NAME=commit content=${full(COMMIT)}>`,
    `<meta name="commit" content="${full(COMMIT)}"`,
  ]) {
    const io = afterApproval({ live });
    await assert.rejects(deployWeb(io), (error) => /does not say clearly/.test(error.message) && !error.message.includes("made-up-private"));
    assert.deepEqual(uploaded(io), []);
  }
  for (const options of [{ live: undefined }, { failOn: (_program, args) => args.includes("get-object") }]) {
    const io = afterApproval(options);
    if ("live" in options) io.live = undefined;
    await assert.rejects(deployWeb(io));
    assert.deepEqual(uploaded(io), []);
  }
});

test("production on GitHub takes only what staging tested in the same attempt", async () => {
  for (const change of [(io) => (io.staging.commit = full(OLD)), (io) => (io.attempt = "2")]) {
    const io = afterApproval();
    change(io);
    await assert.rejects(deployWeb(io));
    assert.deepEqual(uploaded(io), []);
  }
});

test("a person needs --without-staging for production, and may then make the first upload", async () => {
  const refused = fakeIo({ environment: "production" });
  await assert.rejects(deployWeb(refused), /after staging and an approval/);
  assert.deepEqual(uploaded(refused), []);

  const first = fakeIo({ environment: "production" });
  first.live = undefined;
  await deployWeb(first, { withoutStaging: true });
  assert.equal(option(uploads(first).at(-1), "--if-none-match"), "*");
});

test("staging takes a branch, compares nothing and passes on its commit", async () => {
  const io = fakeIo({ contains: () => false });
  const run = io.run;
  io.run = (program, args, options) => (args.includes("--abbrev-ref") ? "feature/made-up" : run(program, args, options));
  await deployWeb(io);
  assert.equal(io.handedOver, undefined);
  io.onGitHub = true;
  await deployWeb(io);
  assert.deepEqual(io.handedOver, { commit: full(COMMIT) });
});

test("a build that does not name its commit is not uploaded", async () => {
  for (const page of ["<p>new</p>", `${mark(OLD)}<p>new</p>`]) {
    const io = fakeIo({ build: { ...BUILD, "index.html": page } });
    await assert.rejects(deployWeb(io), /does not name its commit/);
    assert.deepEqual(uploaded(io), []);
  }
});

test("reads the mark the way the build writes it", () => {
  assert.equal(commitOfPage(`<head>\n    ${mark(OLD)}\n</head>`), full(OLD));
  assert.equal(commitOfPage('<meta name="viewport" content="x">'), undefined);
});

test("a failure says which version visitors get", async () => {
  const page = (_program, args) => args.includes("index.html") && args.includes("put-object");
  for (const [options, message] of [
    [{ failOn: (program) => program === "pnpm" }, /version from before/],
    [{ failOn: (_program, args) => args.includes("logo.svg") }, /version from before/],
    [{ failOn: page }, /unknown whether the page of staging was uploaded/],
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
    [{ "index.html": mark(COMMIT) }, /not complete/],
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
  await assert.rejects(deployWeb(io), /web_bucket_staging[\s\S]*AWS sign-in/);
  assert.ok(io.calls.every(([program]) => program !== "pnpm"));
  assert.deepEqual(uploaded(io), []);
});
