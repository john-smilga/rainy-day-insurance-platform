import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const folder = new URL("../", import.meta.url);
const terraform = readdirSync(folder)
  .filter((name) => name.endsWith(".tf"))
  .map((name) => readFileSync(new URL(name, folder), "utf8"))
  .join("\n");

// A rule or route written inside another resource, where the list below would not show it.
const INLINE_RULE = /^\s*(?:dynamic\s+"(?:ingress|egress|route)"|(?:ingress|egress|route)\s*[={])/m;

function named(pattern, text = terraform) {
  const resources = text.matchAll(new RegExp(`^\\s*resource\\s+"(${pattern})"\\s+"([^"]+)"`, "gm"));
  return [...resources].map(([, type, name]) => `${type}.${name}`).sort();
}

test("sees every way to write a resource", () => {
  assert.deepEqual(named("aws_route", 'resource "aws_route" "with-hyphen" {\n  resource  "aws_route"  "b" {'), [
    "aws_route.b",
    "aws_route.with-hyphen",
  ]);
});

// The Terraform tests check each of these. One that is added must be added there too.
test("there are no other openings in the firewalls", () => {
  assert.deepEqual(named("aws_(?:vpc_security_group_\\w+_rule|security_group_rule|default_security_group|network_acl\\w*)"), [
    "aws_vpc_security_group_egress_rule.database",
    "aws_vpc_security_group_egress_rule.https",
    "aws_vpc_security_group_egress_rule.load_balancer",
    "aws_vpc_security_group_ingress_rule.api",
    "aws_vpc_security_group_ingress_rule.database",
    "aws_vpc_security_group_ingress_rule.load_balancer",
  ]);
  assert.doesNotMatch(terraform, INLINE_RULE);
});

test("there are no other routes, and none for the databases", () => {
  assert.deepEqual(named("aws_(?:route|main_route_table_association|default_route_table|vpc_peering_connection|vpc_endpoint)"), [
    "aws_route.internet",
    "aws_route.nat",
  ]);
});

test("sees rules and routes inside another resource", () => {
  for (const kind of ["ingress", "egress", "route"]) {
    for (const text of [`  ${kind} {`, `  ${kind} = [`, `  dynamic "${kind}" {`]) assert.match(text, INLINE_RULE);
  }
});

// Without this order a request for staging could reach production, through the load balancer's default.
test("the name of a copy becomes public only after the load balancer knows where to send it", () => {
  const dependenciesOf = (type, name) => {
    const [block] = new RegExp(`^resource "${type}" "${name}" \\{[\\s\\S]*?^\\}`, "m").exec(terraform);
    return /^ {2}depends_on = \[([^\]]*)\]/m.exec(block)[1].split(",").map((item) => item.trim());
  };
  assert.ok(dependenciesOf("aws_lb_listener_certificate", "api").includes("aws_lb_listener_rule.api"));
  assert.ok(dependenciesOf("aws_route53_record", "api").includes("aws_lb_listener_certificate.api"));
  assert.ok(dependenciesOf("aws_ecs_service", "api").includes("aws_lb_listener_rule.api"));
});
