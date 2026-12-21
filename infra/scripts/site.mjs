// Checks of a running site, through its public addresses only. The messages never contain anything the site returned.

import { randomUUID } from "node:crypto";
import { environmentOf } from "./environments.mjs";
import { commitOfPage } from "./web.mjs";

const TIMEOUT_MS = 10_000;
const ATTEMPTS = 6;
const PAUSE_MS = 5_000;

const SECURITY_HEADERS = {
  "strict-transport-security": /^max-age=[1-9][0-9]{6,}/,
  "x-content-type-options": /^nosniff$/,
  "x-frame-options": /^SAMEORIGIN$/,
  "referrer-policy": /^strict-origin-when-cross-origin$/,
};

/** Only made of words from this file, so it may appear in a public log. */
class SiteError extends Error {}

function ensure(condition, message) {
  if (!condition) throw new SiteError(message);
}

const typeOf = (response) => (response.headers.get("content-type") ?? "").split(";")[0];

/** The value of an attribute, in any of the ways HTML allows to write it. */
function attribute(tag, name) {
  const [, double, single, bare] = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag) ?? [];
  return double ?? single ?? bare;
}

const tagsOf = (page, name) => page.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? [];

/** Every script and style that a page loads, by address. A script written into the page has none. */
function loadedBy(page) {
  const links = tagsOf(page, "link").map((tag) => ({
    kinds: (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/),
    address: attribute(tag, "href"),
  }));
  const linked = (kind) => links.filter(({ kinds }) => kinds.includes(kind)).map(({ address }) => address);
  return {
    scripts: tagsOf(page, "script").map((tag) => attribute(tag, "src")),
    // Fetched early for the scripts, but they start nothing themselves.
    preloads: linked("modulepreload"),
    styles: linked("stylesheet"),
  };
}

// Made up, so no sign-in of the checks can ever work. A new address each time keeps the limit of tries per email
// out of the way of the next check.
const nobody = () => ({ email: `nobody-${randomUUID()}@example.com`, password: "made-up-wrong-password" });

// The only file the page may load from another site. It is not requested here, so a release does not depend on it.
const FONT = "https://rsms.me/inter/inter.css";

const isOwn = (address) => /^\/assets\/[A-Za-z0-9._-]+$/.test(address ?? "");

/**
 * Every check of one site, each with a name and a function that fails with a short message. With `signIn`, the sign-in
 * must work too: only a release of the API and a new build ask for it, so a web release before the API's still passes.
 */
export function siteChecks(environmentName, io, { commit, signIn = false } = {}) {
  const { site, api } = environmentOf(environmentName);
  // Staging and the previews are copies: they name themselves, and no search engine may list them.
  const isCopy = environmentName !== "production";
  // The API of a preview can be reached only through its site.
  const ways = [[site, "through the site"], ...(api ? [[api, "through its own address"]] : [])];

  const get = async (url, what, init = {}) => {
    let response;
    try {
      response = await io.fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { status: response.status, headers: response.headers, type: typeOf(response), text: await response.text() };
    } catch {
      throw new SiteError(`${what} gives no answer.`);
    }
  };

  const getPage = async () => {
    const page = await get(`${site}/`, "The page");
    ensure(page.status === 200 && page.type === "text/html", "The page does not load.");
    return page;
  };

  /** Whether the answer asks search engines to stay away. */
  const isHidden = ({ headers }) => /\bnoindex\b/.test(headers.get("x-robots-tag") ?? "");

  const checkHeaders = (answer, what) => {
    for (const [name, expected] of Object.entries(SECURITY_HEADERS)) {
      ensure(expected.test(answer.headers.get(name) ?? ""), `${what} has no right header ${name}.`);
    }
    ensure(isHidden(answer) === isCopy, `${what} is wrong about search engines.`);
  };

  const checkApi = async (path, isExpected) => {
    for (const [base, what] of ways) {
      const answer = await get(`${base}${path}`, `${path} ${what}`);
      let body;
      try {
        body = JSON.parse(answer.text);
      } catch {
        // Not JSON, which the next check refuses.
      }
      ensure(answer.status === 200 && isExpected(body, answer.headers), `${path} ${what} does not give the expected answer.`);
      ensure(
        answer.headers.get("x-environment") === (isCopy ? environmentName : null),
        `${path} ${what} comes from the API of another environment.`,
      );
      // CloudFront adds it, so the API's own address does not have it.
      if (base === site) ensure(isHidden(answer) === isCopy, `${path} ${what} is wrong about search engines.`);
    }
  };

  const checks = {
    "the page loads with its own scripts and styles": async () => {
      const { scripts, preloads, styles } = loadedBy((await getPage()).text);
      const ownStyles = styles.filter((address) => address !== FONT);
      ensure(scripts.length > 0 && scripts.every(isOwn), "The page has no script, or one from elsewhere.");
      ensure(preloads.every(isOwn), "The page loads a module from elsewhere.");
      ensure(ownStyles.length > 0 && ownStyles.every(isOwn), "The page has no style of its own, or one from elsewhere.");
      for (const [address, type] of [...[...scripts, ...preloads].map((item) => [item, "text/javascript"]), ...ownStyles.map((item) => [item, "text/css"])]) {
        const file = await get(`${site}${address}`, "A file of the page");
        ensure(file.status === 200 && file.type === type, "A file of the page does not load with the right type.");
        checkHeaders(file, "A file of the page");
      }
    },
    "every page address gives the app, a missing file does not": async () => {
      const { text } = await getPage();
      const other = await get(`${site}/made-up/page`, "Another page address");
      ensure(other.status === 200 && other.text === text, "Another page address does not give the app.");
      ensure((await get(`${site}/made-up.png`, "A missing file")).status >= 400, "A missing file does not give an error.");
    },
    "the API is healthy": () => checkApi("/health", (body) => body?.status === "ok" && body.service === "api"),
    "the API reaches its database": () => checkApi(
        "/api/health/database",
        (body, headers) => JSON.stringify(body) === '{"status":"ok"}' && headers.get("cache-control") === "no-store",
      ),
    "the headers of the page are right": async () => checkHeaders(await getPage(), "The page"),
    "HTTP leads to HTTPS": async () => {
      const answer = await get(`${site.replace("https:", "http:")}/`, "The address without HTTPS");
      const leadsThere = [301, 308].includes(answer.status) && answer.headers.get("location") === `${site}/`;
      ensure(leadsThere, "The address without HTTPS does not lead to the one with it.");
    },
  };
  // Staging and production keep the data they have, while a preview is filled each time.
  if (!api) {
    checks["the database is filled"] = () => checkApi("/api/overview", (body) => Array.isArray(body?.companies) && body.companies.length > 0);
  }
  // A preview has no sign-in of its own, so its API has none of those routes.
  if (!api) {
    checks["a preview has no sign-in"] = async () => {
      ensure((await get(`${site}/api/v1/auth/me`, "The sign-in")).status === 404, "A preview has a sign-in.");
    };
  }
  if (signIn && api) {
    checks["nobody is signed in without a cookie"] = async () => {
      const answer = await get(`${site}/api/v1/auth/me`, "The sign-in");
      ensure(answer.status === 401 && answer.headers.get("cache-control") === "no-store", "The sign-in does not say that nobody is signed in.");
    };
    checks["the data of an organisation needs a sign-in"] = async () => {
      const answer = await get(`${site}/api/v1/organisations/1/overview`, "The data of an organisation");
      ensure(answer.status === 401 && answer.headers.get("cache-control") === "no-store", "The data of an organisation does not ask for a sign-in.");
    };
    checks["the claims of an organisation need a sign-in"] = async () => {
      const answer = await get(`${site}/api/v1/organisations/1/claims`, "The claims of an organisation");
      ensure(answer.status === 401 && answer.headers.get("cache-control") === "no-store", "The claims of an organisation do not ask for a sign-in.");
    };
    checks["the documents of a claim need a sign-in"] = async () => {
      const answer = await get(`${site}/api/v1/organisations/1/claims/1/documents`, "The documents of a claim");
      ensure(answer.status === 401 && answer.headers.get("cache-control") === "no-store", "The documents of a claim do not ask for a sign-in.");
    };
    // Without a cookie or a CSRF header, the CSRF check refuses a decision before anything else is looked at.
    checks["a decision on a claim needs the CSRF token"] = async () => {
      const init = { method: "POST", headers: { "content-type": "application/json" }, body: "{}" };
      const answer = await get(`${site}/api/v1/organisations/1/claims/1/approve`, "A decision on a claim", init);
      let code;
      try {
        code = JSON.parse(answer.text)?.error?.code;
      } catch {
        // Not JSON, which the next check refuses.
      }
      const refused = answer.status === 403 && code === "csrf_failed" && answer.headers.get("cache-control") === "no-store";
      ensure(refused, "A decision on a claim is not refused without the CSRF token.");
    };
    checks["a wrong password is refused"] = async () => {
      const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(nobody()) };
      const answer = await get(`${site}/api/v1/auth/sign-in`, "The sign-in", init);
      // A 503 here means Cognito could not be asked, which is as wrong as a sign-in that works.
      ensure(answer.status === 401 && answer.headers.getSetCookie().length === 0, "The sign-in does not refuse a wrong password.");
    };
  }
  if (commit) {
    checks["the page is the expected version"] = async () => {
      const { text } = await getPage();
      let found;
      try {
        found = commitOfPage(text);
      } catch {
        // An unclear mark is as wrong as another commit.
      }
      ensure(found === commit, "The page is not the expected version.");
    };
  }

  // Right after a release a check may need a moment.
  const patiently = (check) => async () => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await check();
      } catch (error) {
        if (attempt >= ATTEMPTS) throw error instanceof SiteError ? error : new SiteError("The check itself failed.");
        await io.sleep(PAUSE_MS);
      }
    }
  };
  return Object.entries(checks).map(([name, check]) => ({ name, run: patiently(check) }));
}
