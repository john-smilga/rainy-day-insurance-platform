import assert from "node:assert/strict";
import { test } from "node:test";
import { deployWeb } from "./web.mjs";

const SITE = "https://example.com";
const OUTPUTS = { web_bucket: "made-up-bucket", web_url: SITE };
const BUILD = {
  "index.html": "<p>new</p>",
  "logo.svg": "<svg/>",
  "assets/index-aaa.js": "start()",
  "assets/runtime-bbb.js": "runtime()",
  "assets/index-ccc.css": "p{}",
};
const TYPES = { html: "text/html", svg: "image/svg+xml", js: "text/javascript", css: "text/css" };

/** Fake programs and a fake site that serves what was uploaded. */
function fakeIo({ build = BUILD, status = "", failOn = () => false, respond = () => undefined } = {}) {
  let clock = 0;
  const io = {
    calls: [],
    lines: [],
    run(program, args) {
      io.calls.push([program, ...args]);
      if (failOn(program, args)) throw new Error("made-up failure");
      if (program === "git") return status;
      if (program === "terraform") return OUTPUTS[args.at(-1)];
      return "";
    },
    listFiles: () => Object.keys(build),
    readText: (path) => build[path.replace("apps/web/dist/", "")],
    async fetch(url) {
      const file = url.slice(SITE.length + 1) || "index.html";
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
  assert.equal(io.lines.at(-1), `The web app is live: ${SITE}`);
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

for (const output of ["web_bucket", "web_url"]) {
  test(`builds nothing when Terraform cannot read ${output}`, async () => {
    const io = fakeIo({ failOn: (program, args) => program === "terraform" && args.at(-1) === output });
    await assert.rejects(deployWeb(io), new RegExp(`${output}[\\s\\S]*AWS sign-in`));
    assert.ok(io.calls.every(([program]) => program !== "pnpm"));
    assert.deepEqual(uploaded(io), []);
  });
}
