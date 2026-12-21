import assert from "node:assert/strict";
import { test } from "node:test";
import { ENVIRONMENTS, environmentOf } from "./environments.mjs";
import { siteChecks } from "./site.mjs";

const COMMIT = "b".repeat(40);
const PRIVATE = "made-up-private";
const PAGE = [
  `<meta name="commit" content="${COMMIT}">`,
  '<link rel="stylesheet" href="https://rsms.me/inter/inter.css">',
  '<script type="module" crossorigin src="/assets/index-aaa.js"></script>',
  '<link rel="modulepreload" crossorigin href="/assets/runtime-ccc.js">',
  '<link rel="stylesheet" crossorigin href="/assets/index-bbb.css">',
].join("\n");

const FILE_HEADERS = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "SAMEORIGIN",
  "referrer-policy": "strict-origin-when-cross-origin",
};

const html = (body, headers = {}) => ({ status: 200, body, headers: { "content-type": "text/html; charset=utf-8", ...headers } });
const json = (body, headers = {}) => ({ status: 200, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

/** A made-up site that is right. `change` may replace one answer, by its full address. */
function fakeSite(environment, change = () => undefined) {
  const { site, api } = environmentOf(environment);
  const isCopy = environment !== "production";
  const fileHeaders = { ...FILE_HEADERS, ...(isCopy ? { "x-robots-tag": "noindex, nofollow" } : {}) };
  const page = html(PAGE, fileHeaders);
  const label = isCopy ? { "x-environment": environment } : {};
  const answers = {
    [`${site}/`]: page,
    [`${site}/made-up/page`]: page,
    [`${site}/made-up.png`]: { status: 403, body: PRIVATE },
    [`${site}/assets/index-aaa.js`]: { status: 200, body: "start()", headers: { ...fileHeaders, "content-type": "text/javascript" } },
    [`${site}/assets/runtime-ccc.js`]: { status: 200, body: "runtime()", headers: { ...fileHeaders, "content-type": "text/javascript" } },
    [`${site}/assets/index-bbb.css`]: { status: 200, body: "p{}", headers: { ...fileHeaders, "content-type": "text/css" } },
    [`${site.replace("https", "http")}/`]: { status: 301, headers: { location: `${site}/` } },
    // A preview has no sign-in.
    [`${site}/api/v1/auth/me`]: api ? { ...json({ status: "signed out" }, { "cache-control": "no-store" }), status: 401 } : { status: 404, body: PRIVATE },
  };
  if (api) {
    answers[`${site}/api/v1/auth/sign-in`] = { ...json({ status: "wrong email or password" }, { "cache-control": "no-store" }), status: 401 };
    answers[`${site}/api/v1/organisations/1/overview`] = { ...json({ error: { code: "not_signed_in", message: "Sign in first." } }, { "cache-control": "no-store" }), status: 401 };
    answers[`${site}/api/v1/organisations/1/claims`] = { ...json({ error: { code: "not_signed_in", message: "Sign in first." } }, { "cache-control": "no-store" }), status: 401 };
    answers[`${site}/api/v1/organisations/1/claims/1/documents`] = { ...json({ error: { code: "not_signed_in", message: "Sign in first." } }, { "cache-control": "no-store" }), status: 401 };
    answers[`${site}/api/v1/organisations/1/claims/1/approve`] = { ...json({ error: { code: "csrf_failed", message: "No token." } }, { "cache-control": "no-store" }), status: 403 };
  }
  for (const base of api ? [site, api] : [site]) {
    const headers = { ...label, ...(isCopy && base === site ? { "x-robots-tag": "noindex, nofollow" } : {}) };
    answers[`${base}/health`] = json({ status: "ok", service: "api" }, headers);
    answers[`${base}/api/health/database`] = json({ status: "ok" }, { ...headers, "cache-control": "no-store" });
    answers[`${base}/api/overview`] = json({ companies: [{ name: "Made-up Mutual" }] }, headers);
  }
  const io = {
    asked: new Set(),
    slept: 0,
    sleep: async (ms) => {
      io.slept += ms;
    },
    async fetch(url, { redirect, method = "GET", body }) {
      assert.equal(redirect, "manual");
      io.asked.add(url);
      // The only POSTs: a sign-in with a made-up address and a wrong password, and a decision without a token.
      if (method !== "GET" && url === `${site}/api/v1/organisations/1/claims/1/approve`) assert.equal(body, "{}");
      else if (method !== "GET") {
        assert.equal(url, `${site}/api/v1/auth/sign-in`);
        assert.match(JSON.parse(body).email, /^nobody-[0-9a-f-]{36}@example\.com$/);
      }
      const answer = change(url, io) ?? answers[url];
      assert.ok(answer, `unexpected address: ${url}`);
      if (answer instanceof Error) throw answer;
      return new Response(answer.body, { status: answer.status, headers: answer.headers });
    },
  };
  return io;
}

/** The messages of the checks that fail. */
async function failures(environment, change, options) {
  const messages = [];
  const io = fakeSite(environment, change);
  for (const { run } of siteChecks(environment, io, options)) {
    try {
      await run();
    } catch (error) {
      messages.push(error.message);
      assert.ok(!error.stack.includes(PRIVATE));
    }
  }
  return messages;
}

for (const environment of ["staging", "production"]) {
  test(`a right ${environment} passes, and only its own addresses are asked`, async () => {
    const io = fakeSite(environment);
    for (const { run } of siteChecks(environment, io, { commit: COMMIT, signIn: true })) await run();
    assert.ok(io.asked.has(`${ENVIRONMENTS[environment].site}/api/v1/auth/sign-in`));
    assert.ok(io.asked.has(`${ENVIRONMENTS[environment].site}/api/v1/organisations/1/overview`));
    assert.ok(io.asked.has(`${ENVIRONMENTS[environment].site}/api/v1/organisations/1/claims`));
    assert.ok(io.asked.has(`${ENVIRONMENTS[environment].site}/api/v1/organisations/1/claims/1/documents`));
    assert.ok(io.asked.has(`${ENVIRONMENTS[environment].site}/api/v1/organisations/1/claims/1/approve`));
    assert.equal(io.slept, 0);
    const hosts = new Set([...io.asked].map((url) => new URL(url).host));
    const { site, api } = ENVIRONMENTS[environment];
    assert.deepEqual([...hosts].sort(), [new URL(site).host, new URL(api).host].sort());
  });
}

test("a right preview passes, and is asked only through its site", async () => {
  const io = fakeSite("pr-25");
  for (const { run } of siteChecks("pr-25", io, { commit: COMMIT })) await run();
  assert.deepEqual([...new Set([...io.asked].map((url) => new URL(url).host))], ["pr-25.preview.rainydayplatform.com"]);
});

test("a preview that shows staging, another preview or an empty database fails", async () => {
  const { site } = environmentOf("pr-25");
  for (const name of ["staging", "pr-26"]) {
    const answer = json({ status: "ok", service: "api" }, { "x-environment": name, "x-robots-tag": "noindex" });
    const messages = await failures("pr-25", (url) => (url === `${site}/health` ? answer : undefined));
    assert.ok(messages.some((text) => /another environment/.test(text)));
  }
  const empty = json({ companies: [] }, { "x-environment": "pr-25", "x-robots-tag": "noindex" });
  const messages = await failures("pr-25", (url) => (url === `${site}/api/overview` ? empty : undefined));
  assert.ok(messages.some((text) => /overview .*expected answer/.test(text)));
});

test("there is no other environment", () => {
  for (const name of ["", "pr-0", "pr-025", "pr-50000", "toString", "pr-1/x"]) assert.throws(() => siteChecks(name, {}));
});

const { site: SITE, api: API } = ENVIRONMENTS.staging;
const at = (address, answer) => (url) => (url === address ? answer : undefined);
const pageWith = (text) => at(`${SITE}/`, html(text, { ...FILE_HEADERS, "x-robots-tag": "noindex" }));

for (const [name, change, message] of [
  ["a page with an error", at(`${SITE}/`, { status: 503, body: PRIVATE }), /page does not load/],
  ["no answer", at(`${SITE}/`, new Error(PRIVATE)), /page gives no answer/],
  ["a script of another site", pageWith(PAGE.replace("/assets/index-aaa.js", `https://${PRIVATE}.example.com/a.js`)), /script, or one from elsewhere/],
  ["a script of another host without a scheme", pageWith(PAGE.replace("/assets/index-aaa.js", "//other.example.com/a.js")), /script, or one from elsewhere/],
  ["no style of its own", pageWith(PAGE.replace("/assets/index-bbb.css", "https://other.example.com/b.css")), /no style of its own, or one from elsewhere/],
  ["a script with the wrong type", at(`${SITE}/assets/index-aaa.js`, html(PRIVATE)), /right type/],
  ["a script that leads elsewhere", at(`${SITE}/assets/index-aaa.js`, { status: 302, headers: { location: "https://other.example.com" } }), /right type/],
  ["a page address that gives something else", at(`${SITE}/made-up/page`, html(PRIVATE)), /does not give the app/],
  ["a missing file that gives the app", at(`${SITE}/made-up.png`, html(PAGE)), /missing file/],
  ["the API of production behind the site", at(`${SITE}/health`, json({ status: "ok", service: "api" })), /through the site comes from the API of another/],
  ["the API of production at the API's address", at(`${API}/health`, json({ status: "ok", service: "api" })), /own address comes from the API of another/],
  ["a page in place of the API", at(`${SITE}/health`, html(PRIVATE)), /does not give the expected answer/],
  ["an unreachable database", at(`${API}/api/health/database`, { status: 503, body: JSON.stringify({ status: PRIVATE }) }), /database .*expected answer/],
  ["a health answer in place of the database's", at(`${API}/api/health/database`, json({ status: "ok", service: "api" }, { "x-environment": "staging", "cache-control": "no-store" })), /database .*expected answer/],
  ["a database answer that may be kept", at(`${API}/api/health/database`, json({ status: "ok" }, { "x-environment": "staging" })), /database .*expected answer/],
  ["an API that may be listed", at(`${SITE}/health`, json({ status: "ok", service: "api" }, { "x-environment": "staging" })), /wrong about search engines/],
  ["a missing module", at(`${SITE}/assets/runtime-ccc.js`, { status: 403, body: PRIVATE }), /right type/],
  ["a module of another site", pageWith(PAGE.replace("/assets/runtime-ccc.js", "https://other.example.com/c.js")), /module from elsewhere/],
  ["only preloaded modules", pageWith(PAGE.replace(/<script.*<\/script>/, "")), /no script/],
  ["one more script of another site", pageWith(`${PAGE}<script src='https://other.example.com/a.js'></script>`), /script, or one from elsewhere/],
  ["one more script without quotes", pageWith(`${PAGE}<SCRIPT SRC=https://other.example.com/a.js></SCRIPT>`), /script, or one from elsewhere/],
  ["a script written into the page", pageWith(`${PAGE}<script>start()</script>`), /script, or one from elsewhere/],
  ["one more style of another site", pageWith(`${PAGE}<link rel='preload stylesheet' href='https://other.example.com/b.css'>`), /style of its own, or one from elsewhere/],
  ["a script without security headers", at(`${SITE}/assets/index-aaa.js`, { status: 200, body: "start()", headers: { "content-type": "text/javascript", "x-robots-tag": "noindex" } }), /file of the page has no right header/],
  ["a style that may be listed", at(`${SITE}/assets/index-bbb.css`, { status: 200, body: "p{}", headers: { ...FILE_HEADERS, "content-type": "text/css" } }), /file of the page is wrong about search engines/],
  ["no security header", at(`${SITE}/`, html(PAGE, { "x-robots-tag": "noindex" })), /strict-transport-security/],
  ["a staging that may be listed", at(`${SITE}/`, html(PAGE, FILE_HEADERS)), /page is wrong about search engines/],
  ["no way from HTTP to HTTPS", at(`${SITE.replace("https", "http")}/`, html(PAGE)), /without HTTPS/],
  ["a way from HTTP to another site", at(`${SITE.replace("https", "http")}/`, { status: 301, headers: { location: `https://${PRIVATE}.example.com/` } }), /without HTTPS/],
]) {
  test(`staging with ${name} fails with a short message`, async () => {
    const messages = await failures("staging", change);
    assert.ok(messages.some((text) => message.test(text)), messages.join("\n"));
  });
}

test("a production that asks not to be listed, or names staging, fails", async () => {
  const { site } = ENVIRONMENTS.production;
  const hidden = await failures("production", at(`${site}/`, html(PAGE, { ...FILE_HEADERS, "x-robots-tag": "noindex" })));
  assert.ok(hidden.some((text) => /page is wrong about search engines/.test(text)));
  const label = { "x-environment": "staging" };
  const wrong = await failures("production", at(`${site}/health`, json({ status: "ok", service: "api" }, label)));
  assert.ok(wrong.some((text) => /another environment/.test(text)));
});

test("the commit of the page counts only when one is expected", async () => {
  const other = pageWith(PAGE.replace(COMMIT, "c".repeat(40)));
  const ofPage = (messages) => messages.filter((text) => /expected version/.test(text)).length;
  assert.equal(ofPage(await failures("staging", other)), 0);
  assert.equal(ofPage(await failures("staging", other, { commit: COMMIT })), 1);
  assert.equal(ofPage(await failures("staging", pageWith(PAGE + PAGE), { commit: COMMIT })), 1);
});

test("a site that needs a moment passes", async () => {
  const messages = await failures("staging", (_url, io) => (io.slept < 20_000 ? new Error("not yet") : undefined));
  assert.deepEqual(messages, []);
});

test("the sign-in is checked only when it is asked for, so a web release before the API's passes", async () => {
  const io = fakeSite("staging", (url) => (/\/api\/v1\/(auth|organisations)\//.test(url) ? { status: 404, body: PRIVATE } : undefined));
  for (const { run } of siteChecks("staging", io, { commit: COMMIT })) await run();
  assert.ok(![...io.asked].some((url) => /\/api\/v1\/(auth|organisations)\//.test(url)));
});

test("a preview with a sign-in fails", async () => {
  const { site } = environmentOf("pr-25");
  const messages = await failures("pr-25", at(`${site}/api/v1/auth/me`, { ...json({ status: "signed out" }, { "cache-control": "no-store" }), status: 401 }));
  assert.ok(messages.some((text) => /preview has a sign-in/.test(text)), messages.join("\n"));
});

{
  const { site } = ENVIRONMENTS.staging;
  const signIn = `${site}/api/v1/auth/sign-in`;
  for (const [name, change, message] of [
    ["no sign-in", (url) => (url.includes("/api/v1/auth/") ? { status: 404, body: PRIVATE } : undefined), /nobody is signed in/],
    ["an answer about who is signed in that may be kept", at(`${site}/api/v1/auth/me`, { status: 401, body: "{}" }), /nobody is signed in/],
    ["Cognito out", at(signIn, { status: 503, body: PRIVATE }), /does not refuse a wrong password/],
    ["the data of an organisation open to all", at(`${site}/api/v1/organisations/1/overview`, json({ companies: [], latestClaims: [] })), /organisation does not ask for a sign-in/],
    ["no organisations on the API", at(`${site}/api/v1/organisations/1/overview`, { status: 404, body: PRIVATE }), /organisation does not ask for a sign-in/],
    ["the claims of an organisation open to all", at(`${site}/api/v1/organisations/1/claims`, json({ data: [], nextCursor: null })), /claims of an organisation do not ask for a sign-in/],
    ["no claims on the API", at(`${site}/api/v1/organisations/1/claims`, { status: 404, body: PRIVATE }), /claims of an organisation do not ask for a sign-in/],
    ["claims of an organisation that may be kept", at(`${site}/api/v1/organisations/1/claims`, { status: 401, body: "{}" }), /claims of an organisation do not ask for a sign-in/],
    ["the documents of a claim open to all", at(`${site}/api/v1/organisations/1/claims/1/documents`, json({ data: [] })), /documents of a claim do not ask for a sign-in/],
    ["no documents on the API", at(`${site}/api/v1/organisations/1/claims/1/documents`, { status: 404, body: PRIVATE }), /documents of a claim do not ask for a sign-in/],
    ["a decision without the CSRF token that goes through", at(`${site}/api/v1/organisations/1/claims/1/approve`, json({ id: 1, status: "approved" })), /decision on a claim is not refused/],
    ["no decisions on the API", at(`${site}/api/v1/organisations/1/claims/1/approve`, { status: 404, body: PRIVATE }), /decision on a claim is not refused/],
    ["a refusal of a decision from somewhere other than the API", at(`${site}/api/v1/organisations/1/claims/1/approve`, { status: 403, body: PRIVATE, headers: { "cache-control": "no-store" } }), /decision on a claim is not refused/],
    ["a wrong password that works", at(signIn, { status: 204, headers: [["set-cookie", `__Host-rainy_day_access=${PRIVATE}`]] }), /does not refuse a wrong password/],
    ["a refusal that still sets a cookie", at(signIn, { status: 401, body: "{}", headers: [["set-cookie", `__Host-rainy_day_csrf=${PRIVATE}`]] }), /does not refuse a wrong password/],
  ]) {
    test(`a sign-in with ${name} fails with a short message`, async () => {
      const messages = await failures("staging", change, { signIn: true });
      assert.ok(messages.some((text) => message.test(text)), messages.join("\n"));
    });
  }
}
