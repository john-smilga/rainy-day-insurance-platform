import { EventEmitter, once } from "node:events";
import { createServer, type AddressInfo, type Socket } from "node:net";
import type { PoolConfig } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseConfig } from "./database-config.js";
import { CHECK_LIFETIME_MS, createDatabaseCheck, createPool, createTransaction, errorCode, poolSettings } from "./database.js";
import { duringRequest } from "./log.js";

const AWS: DatabaseConfig = {
  kind: "aws",
  host: "made-up.example.com",
  database: "rainy_day",
  user: "made_up_user",
  secretArn: "made-up-arn",
};
const LOCAL: DatabaseConfig = {
  kind: "local",
  host: "localhost",
  port: 5433,
  database: "rainy_day",
  user: "someone",
  password: "made-up",
};

let logged: unknown[] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    logged.push(JSON.parse(String(line)));
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("poolSettings", () => {
  it.each([AWS, LOCAL])("limits connections and waiting", (config) => {
    expect(poolSettings(config, async () => undefined)).toMatchObject({
      max: 5,
      connectionTimeoutMillis: 3_000,
      query_timeout: 3_000,
      idleTimeoutMillis: 300_000,
      maxLifetimeSeconds: 600,
    });
  });

  it("encrypts and checks the server on AWS", () => {
    const settings = poolSettings(AWS, async () => undefined);
    expect(settings).toMatchObject({ host: "made-up.example.com", port: 5432, database: "rainy_day", user: "made_up_user" });
    expect(settings.ssl).toMatchObject({ rejectUnauthorized: true, ca: expect.stringContaining("BEGIN CERTIFICATE") });
    expect(settings.ssl).not.toHaveProperty("checkServerIdentity");
  });

  it("uses no encryption for a local database", () => {
    expect(poolSettings(LOCAL)).toMatchObject({
      host: "localhost",
      port: 5433,
      database: "rainy_day",
      user: "someone",
      password: "made-up",
      ssl: false,
    });
  });
});

/** Stands in for a connection to PostgreSQL. It asks for the password like the real one. */
class FakeClient extends EventEmitter {
  static passwords: string[] = [];
  // The pool keeps only connections that say they still work.
  readonly _queryable = true;
  readonly #password: () => Promise<string>;
  constructor(settings: { password: () => Promise<string> }) {
    super();
    this.#password = settings.password;
  }
  connect(done: (error?: Error) => void): void {
    this.#password().then(
      (password) => {
        FakeClient.passwords.push(password);
        done();
      },
      (error: Error) => done(error),
    );
  }
  end(done?: () => void): void {
    done?.();
  }
  ref(): void {}
  unref(): void {}
}

describe("createPool", () => {
  it("asks for the password again when a busy connection has lived too long", async () => {
    vi.useFakeTimers();
    FakeClient.passwords = [];
    let current = "first";
    const readSecret = async () => JSON.stringify({ password: current });
    const pool = createPool({ ...poolSettings(AWS, readSecret), Client: FakeClient } as unknown as PoolConfig);

    for (let minute = 0; minute < 9; minute += 3) {
      (await pool.connect()).release();
      await vi.advanceTimersByTimeAsync(3 * 60_000);
    }
    expect(FakeClient.passwords).toEqual(["first"]);

    const inUse = await pool.connect();
    current = "second";
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    inUse.release();
    (await pool.connect()).release();
    expect(FakeClient.passwords).toEqual(["first", "second"]);
  });

  it("closes a connection whose password cannot be read", async () => {
    const sockets: Socket[] = [];
    // Asks every visitor for a password, the way PostgreSQL does.
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      socket.once("data", () => socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3])));
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const { password, max } = poolSettings(AWS, async () => "made-up-text");
    const pool = createPool({ host: "127.0.0.1", port, user: "someone", password, max });
    try {
      for (let turn = 0; turn < 3; turn += 1) {
        await expect(pool.query("SELECT 1")).rejects.toThrow("The database secret holds no password.");
      }
      await vi.waitFor(() => expect(sockets.map((socket) => socket.destroyed)).toEqual([true, true, true]));
      expect(pool.totalCount).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      server.close();
      await pool.end();
    }
  });

  it("survives a connection that breaks while idle, and logs no address", () => {
    const pool = createPool(poolSettings(LOCAL));
    const error = Object.assign(new Error("lost made-up.example.com"), { code: "ECONNRESET" });
    duringRequest("made-up-request", () => pool.emit("error", error, undefined as never));
    expect(logged).toEqual([expect.objectContaining({ level: "error", event: "database_error", code: "ECONNRESET", message: "database error" })]);
    expect(JSON.stringify(logged)).not.toContain("made-up.example.com");
    expect(JSON.stringify(logged)).not.toContain("made-up-request");
  });
});

describe("createTransaction", () => {
  function lending(failOn?: string) {
    const said: string[] = [];
    const released: unknown[] = [];
    const client = Object.assign(new EventEmitter(), {
      query: async (sql: string) => {
        said.push(sql);
        if (sql === failOn) throw new Error(`${sql} failed`);
        return { rows: [{ said: sql }] };
      },
      release: (error?: Error | boolean) => {
        released.push(error);
      },
    });
    return { transaction: createTransaction({ connect: async () => client }), said, released, client };
  }

  it("listens for errors of the connection while it is lent, and stops before giving a healthy one back", async () => {
    const { transaction, client } = lending();
    await transaction(async () => {
      expect(client.listenerCount("error")).toBe(1);
    });
    expect(client.listenerCount("error")).toBe(0);
  });

  it("survives an error the connection emits while lent, and has the broken connection closed", async () => {
    const { transaction, said, released, client } = lending();
    const broke = new Error("made-up connection reset");
    await expect(
      transaction(async (query) => {
        expect(() => client.emit("error", broke)).not.toThrow();
        await query("UPDATE made_up");
        throw broke;
      }),
    ).rejects.toThrow(broke);
    expect(said).not.toContain("ROLLBACK");
    expect(released).toEqual([broke]);
  });

  it("closes a connection that broke even when the work itself went through", async () => {
    const { transaction, released, client } = lending();
    const broke = new Error("made-up connection reset");
    await transaction(async () => {
      client.emit("error", broke);
    });
    expect(released).toEqual([broke]);
  });

  it("keeps the work and gives the connection back", async () => {
    const { transaction, said, released } = lending();
    expect(await transaction(async (query) => (await query("UPDATE made_up")).rows)).toEqual([{ said: "UPDATE made_up" }]);
    expect([said, released]).toEqual([["BEGIN", "UPDATE made_up", "COMMIT"], [undefined]]);
  });

  it("undoes the work when any of it fails, the commit included, and passes the failure on", async () => {
    for (const failOn of ["SELECT made_up", "COMMIT"]) {
      const { transaction, said, released } = lending(failOn);
      await expect(
        transaction(async (query) => {
          await query("UPDATE made_up");
          await query("SELECT made_up");
        }),
      ).rejects.toThrow(`${failOn} failed`);
      expect(said.at(-1)).toBe("ROLLBACK");
      expect(released).toEqual([undefined]);
    }
  });

  it("closes a connection whose rollback failed instead of lending it again", async () => {
    const { transaction, released } = lending("ROLLBACK");
    await expect(
      transaction(async () => {
        throw new Error("the work failed");
      }),
    ).rejects.toThrow("the work failed");
    expect(released).toEqual([true]);
  });
});

describe("errorCode", () => {
  it.each([
    [Object.assign(new Error("private"), { code: "28P01" }), "28P01"],
    [Object.assign(new Error("private"), { name: "AccessDeniedException" }), "AccessDeniedException"],
    [Object.assign(new Error("private"), { code: "has private.example.com" }), "Error"],
    ["private", "unknown"],
  ])("never shows the text of an error", (error, expected) => {
    expect(errorCode(error)).toBe(expected);
  });
});

describe("createDatabaseCheck", () => {
  it("asks once for everyone who waits, keeps the answer for a while, then asks again", async () => {
    let time = 0;
    const query = vi.fn(async () => undefined);
    const check = createDatabaseCheck(query, () => time);
    expect(await Promise.all([check(), check(), check()])).toEqual([true, true, true]);
    time = CHECK_LIFETIME_MS - 1;
    expect(await check()).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith("SELECT 1");
    time = CHECK_LIFETIME_MS;
    await check();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("says no when the database fails, logs no address, and recovers", async () => {
    let time = 0;
    const query = vi.fn(async (): Promise<unknown> => undefined);
    query.mockRejectedValueOnce(Object.assign(new Error("connect made-up.example.com"), { code: "ECONNREFUSED" }));
    const check = createDatabaseCheck(query, () => time);
    expect(await check()).toBe(false);
    expect(logged).toEqual([expect.objectContaining({ level: "error", event: "database_error", code: "ECONNREFUSED", message: "database error" })]);
    expect(JSON.stringify(logged)).not.toContain("made-up.example.com");
    time = CHECK_LIFETIME_MS;
    expect(await check()).toBe(true);
  });

  it("recovers after a query that fails before it starts", async () => {
    let time = 0;
    const query = vi.fn(async (): Promise<unknown> => undefined);
    query.mockImplementationOnce(() => {
      throw new Error("made-up");
    });
    const check = createDatabaseCheck(query, () => time);
    expect(await check()).toBe(false);
    time = CHECK_LIFETIME_MS;
    expect(await check()).toBe(true);
  });
});
