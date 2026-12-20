import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSecretReader, passwordFrom } from "./database-password.js";

afterEach(() => vi.restoreAllMocks());

describe("database password", () => {
  it("asks for the current version of exactly this secret", async () => {
    const send = vi.spyOn(SecretsManagerClient.prototype, "send").mockImplementation(async () => ({ SecretString: "made-up" }));
    await expect(createSecretReader()("made-up-arn")).resolves.toBe("made-up");
    expect(send.mock.calls[0]?.[0].input).toEqual({ SecretId: "made-up-arn", VersionStage: "AWSCURRENT" });
  });

  it("gives up when Secrets Manager takes the question and never answers", async () => {
    const server = createServer(() => {}).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    // Named here, so the test never finds the settings of a real account.
    const read = createSecretReader({
      endpoint: `http://127.0.0.1:${port}`,
      credentials: { accessKeyId: "made-up", secretAccessKey: "made-up" },
    });
    try {
      await expect(read("made-up-arn")).rejects.toMatchObject({ name: "TimeoutError" });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("takes the password out of the secret", () => {
    expect(passwordFrom('{"username":"someone","password":"made-up"}')).toBe("made-up");
  });

  it.each([undefined, "", "made-up-text", "null", "[]", '"made-up-text"', "{}", '{"password":""}', '{"password":7}'])(
    "refuses a secret without a password, and does not show it: %s",
    (secret) => {
      expect(() => passwordFrom(secret)).toThrow(new Error("The database secret holds no password."));
    },
  );
});
