import { GetSecretValueCommand, SecretsManagerClient, type SecretsManagerClientConfig } from "@aws-sdk/client-secrets-manager";

export type ReadSecret = (secretArn: string) => Promise<string | undefined>;

/** Asks Secrets Manager for the version of the secret that is valid now. */
export function createSecretReader(settings: Pick<SecretsManagerClientConfig, "endpoint" | "credentials"> = {}): ReadSecret {
  const client = new SecretsManagerClient({
    ...settings,
    region: "us-east-1",
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 1_000, requestTimeout: 1_000, throwOnRequestTimeout: true },
  });
  return async (secretArn) => {
    const answer = await client.send(new GetSecretValueCommand({ SecretId: secretArn, VersionStage: "AWSCURRENT" }));
    return answer.SecretString;
  };
}

function parse(secret: string | undefined): unknown {
  try {
    return JSON.parse(secret ?? "");
  } catch {
    // The parser's own error would show a part of the secret.
    return undefined;
  }
}

/** Takes the password out of a secret that RDS made. */
export function passwordFrom(secret: string | undefined): string {
  const content = parse(secret);
  const password = typeof content === "object" && content !== null && "password" in content ? content.password : undefined;
  if (typeof password !== "string" || password === "") throw new Error("The database secret holds no password.");
  return password;
}
