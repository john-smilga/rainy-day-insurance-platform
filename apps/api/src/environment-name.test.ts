import { describe, expect, it } from "vitest";
import { readEnvironmentName } from "./environment-name.js";

describe("readEnvironmentName", () => {
  it("knows staging and no name at all", () => {
    expect(readEnvironmentName({ ENVIRONMENT_NAME: "staging" })).toBe("staging");
    expect(readEnvironmentName({})).toBeUndefined();
  });

  it("knows a preview by the number of its pull request", () => {
    expect(readEnvironmentName({ ENVIRONMENT_NAME: "pr-25" })).toBe("pr-25");
  });

  it.each(["", "production", "Staging", "pr-", "pr-0", "pr-025", "pr-123456", "pr-1 ", "pr-1.5"])("refuses %j", (name) => {
    expect(() => readEnvironmentName({ ENVIRONMENT_NAME: name })).toThrow(/ENVIRONMENT_NAME/);
  });
});
