import { describe, expect, it } from "vitest";
import { readEnvironmentName } from "./environment-name.js";

describe("readEnvironmentName", () => {
  it("knows staging and no name at all", () => {
    expect(readEnvironmentName({ ENVIRONMENT_NAME: "staging" })).toBe("staging");
    expect(readEnvironmentName({})).toBeUndefined();
  });

  it.each(["", "production", "Staging"])("refuses %j", (name) => {
    expect(() => readEnvironmentName({ ENVIRONMENT_NAME: name })).toThrow(/ENVIRONMENT_NAME/);
  });
});
