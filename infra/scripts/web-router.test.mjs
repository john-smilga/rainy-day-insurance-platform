import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// The same file Terraform publishes. CloudFront has no modules, so it exports nothing.
const source = readFileSync(new URL("../web-router.js", import.meta.url), "utf8");

function route(uri, { host = "example.com", querystring = {} } = {}) {
  const event = { request: { method: "GET", uri, querystring, headers: { host: { value: host } } } };
  const result = runInNewContext(`${source}\nhandler(event);`, { event });
  return JSON.parse(JSON.stringify(result));
}

for (const uri of ["/", "/claims", "/claims/12", "/claims/12/", "/v1.2/claims"]) {
  test(`serves the React app for ${uri}`, () => assert.equal(route(uri).uri, "/index.html"));
}

for (const uri of ["/assets/app.js", "/assets/missing", "/favicon.ico", "/index.html", "/health", "/api/hello", "/api/v1/claims/12"]) {
  test(`leaves ${uri} alone`, () => assert.equal(route(uri).uri, uri));
}

for (const [uri, file] of [["/", "/index.html"], ["/claims/12", "/index.html"], ["/assets/app.js", "/assets/app.js"], ["/favicon.ico", "/favicon.ico"]]) {
  test(`a preview gets ${uri} from its own folder`, () => {
    assert.equal(route(uri, { host: "pr-25.preview.example.com" }).uri, `/pr-25${file}`);
  });
}

for (const uri of ["/health", "/api/claims"]) {
  test(`a preview sends ${uri} to the API as it is`, () => assert.equal(route(uri, { host: "pr-25.preview.example.com" }).uri, uri));
}

for (const host of ["pr-0.preview.example.com", "pr-025.preview.example.com", "other.preview.example.com", "pr-25.example.com", "staging.example.com"]) {
  test(`${host} has no folder of a preview`, () => assert.equal(route("/claims", { host }).uri, "/index.html"));
}

test("leaves the query of a normal request alone", () => {
  const querystring = { page: { value: "2" } };
  assert.deepEqual(route("/api/claims", { querystring }).querystring, querystring);
});

for (const uri of ["/", "/claims/12", "/api/hello", "/health"]) {
  test(`redirects www to the main address for ${uri}`, () => {
    const result = route(uri, { host: "www.example.com" });
    assert.equal(result.statusCode, 308);
    assert.equal(result.headers.location.value, `https://example.com${uri}`);
  });
}

test("keeps the query in the redirect, with repeated and empty values", () => {
  const querystring = {
    tag: { value: "a%20b", multiValue: [{ value: "a%20b" }, { value: "c" }] },
    empty: { value: "" },
    page: { value: "2" },
  };
  const result = route("/claims", { host: "www.example.com", querystring });
  assert.equal(result.headers.location.value, "https://example.com/claims?tag=a%20b&tag=c&empty&page=2");
});
