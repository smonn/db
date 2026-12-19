import { describe, expect, it, vi } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import type { Connect, Driver } from "../../runtime/ports/index.ts";
import { currentDatabase, databaseExistsOn, listingIdleDatabases } from "./shadow.test-helper.ts";
import { sweepStaleDatabases, withShadowDatabases } from "./shadow.ts";

const db = useTestDatabase();
const databaseExists = databaseExistsOn(db.driver);

describe("withShadowDatabases", () => {
  it("creates uniquely named Shadow and Definition databases, then drops both", async () => {
    const start = Math.floor(Date.now() / 1000);
    const names = await withShadowDatabases(db.driver, db.connect, async (databases) => {
      const shadow = await currentDatabase(databases.shadow);
      const definition = await currentDatabase(databases.definition);
      expect(await databaseExists(shadow)).toBe(true);
      expect(await databaseExists(definition)).toBe(true);
      return { shadow, definition };
    });

    expect(names.shadow).toMatch(/^smonn_db_shadow_\d+_[0-9a-f]{8}$/u);
    expect(names.definition).toMatch(/^smonn_db_definition_\d+_[0-9a-f]{8}$/u);
    const seconds = Number(/_(\d+)_/u.exec(names.shadow)?.[1]);
    expect(seconds).toBeGreaterThanOrEqual(start);
    expect(seconds).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    expect(await databaseExists(names.shadow)).toBe(false);
    expect(await databaseExists(names.definition)).toBe(false);
  });

  it("drops both databases when the callback throws", async () => {
    const names: string[] = [];
    await expect(
      withShadowDatabases(db.driver, db.connect, async ({ shadow, definition }) => {
        names.push(await currentDatabase(shadow), await currentDatabase(definition));
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(names).toHaveLength(2);
    expect(await Promise.all(names.map((name) => databaseExists(name)))).toStrictEqual([
      false,
      false,
    ]);
  });

  it("closes each connection it opened, Definition first, once the callback settles", async () => {
    const closed: string[] = [];
    const connect: Connect = async (name) => {
      const connection = await db.connect(name);
      return {
        driver: connection.driver,
        close: () => {
          closed.push(name);
          return connection.close();
        },
      };
    };

    const names = await withShadowDatabases(db.driver, connect, async (databases) => ({
      shadow: await currentDatabase(databases.shadow),
      definition: await currentDatabase(databases.definition),
    }));

    expect(closed).toStrictEqual([names.definition, names.shadow]);
  });

  it("sets check_function_bodies on the Shadow database's role, and nothing on the Definition database", async () => {
    const settingsOf = async (name: string): Promise<string[]> => {
      const { rows } = await db.driver.query(
        "select s.setconfig::text as config from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase where d.datname = $1",
        [name],
      );
      return rows.map((row) => String(row["config"]));
    };

    const settings = await withShadowDatabases(db.driver, db.connect, async (databases) => ({
      shadow: await settingsOf(await currentDatabase(databases.shadow)),
      definition: await settingsOf(await currentDatabase(databases.definition)),
    }));

    expect(settings).toStrictEqual({ shadow: ["{check_function_bodies=on}"], definition: [] });
  });

  it("refuses a role without CREATEDB, naming the privilege", async () => {
    const role = `smonn_db_test_${crypto.randomUUID().replaceAll("-", "")}`;
    await db.driver.execute(`create role ${role} nocreatedb`);
    try {
      await db.driver.session(async (session) => {
        await session.execute(`set role ${role}`);
        const driver: Driver = { ...session, session: (fn) => fn(session) };

        await expect(withShadowDatabases(driver, db.connect, async () => {})).rejects.toThrow(
          `generate creates its Shadow database, so role "${role}" needs CREATEDB`,
        );
      });
    } finally {
      await db.driver.execute(`drop role ${role}`);
    }
  });

  it("refuses when the role check returns no row, and creates nothing", async () => {
    const executed: string[] = [];
    const driver: Driver = {
      execute: (sql) => {
        executed.push(sql);
        return Promise.resolve();
      },
      // The version check asks first, then the role check, which finds no pg_roles row.
      query: vi
        .fn<Driver["query"]>()
        .mockResolvedValueOnce({ rows: [{ server_version_num: "180000" }], count: 1 })
        .mockResolvedValue({ rows: [], count: 0 }),
      session: () => Promise.reject(new Error("unexpected session")),
      transaction: () => Promise.reject(new Error("unexpected transaction")),
    };

    await expect(withShadowDatabases(driver, db.connect, async () => {})).rejects.toThrow(
      'generate creates its Shadow database, so role "undefined" needs CREATEDB',
    );
    expect(executed).toStrictEqual([]);
  });

  it("refuses a server older than Postgres 18 before it creates a database", async () => {
    const executed: string[] = [];
    const queried: string[] = [];
    // Also lacks CREATEDB, so a check that ran first would throw its own error instead.
    const driver: Driver = {
      execute: (sql) => {
        executed.push(sql);
        return Promise.resolve();
      },
      query: (sql) => {
        queried.push(sql);
        return Promise.resolve({
          rows: [{ allowed: false, role: "nobody", server_version_num: "170006" }],
          count: 1,
        });
      },
      session: () => Promise.reject(new Error("unexpected session")),
      transaction: () => Promise.reject(new Error("unexpected transaction")),
    };

    await expect(withShadowDatabases(driver, db.connect, async () => {})).rejects.toThrow(
      "smonn/db needs Postgres 18 or newer, and this server runs Postgres 17",
    );
    expect(queried).toHaveLength(1);
    expect(executed).toStrictEqual([]);
  });

  it("sweeps stale Shadow and Definition databases before it creates its own", async () => {
    // Never created, since generate tests in other files sweep the real prefixes concurrently.
    // The server lists them as idle, so the sweep takes them for leftovers.
    const hoursAgo = Math.floor(Date.now() / 1000) - 7200;
    const stale = [
      `smonn_db_shadow_${hoursAgo}_deadbeef`,
      `smonn_db_definition_${hoursAgo}_deadbeef`,
    ];
    const executed: string[] = [];
    const driver = listingIdleDatabases(db.driver, stale, executed);

    await withShadowDatabases(driver, db.connect, async () => {});

    const statements = executed.filter((script) => /^(drop|create) database/u.test(script));
    expect(statements.slice(0, 3)).toStrictEqual([
      ...stale.map((name) => `drop database if exists "${name}" with (force)`),
      expect.stringMatching(/^create database/u),
    ]);
  });
});

describe("sweepStaleDatabases", () => {
  // Its own prefix, since the generate tests in other files sweep the real ones concurrently.
  const prefix = `smonn_db_sweep_${crypto.randomUUID().slice(0, 8)}_`;
  const now = Math.floor(Date.now() / 1000);

  it("drops idle databases older than an hour, logging each name", async () => {
    const stale = `${prefix}${now - 3601}_00000000`;
    const fresh = `${prefix}${now - 60}_11111111`;
    const busy = `${prefix}${now - 3601}_22222222`;
    const unnamed = `${prefix}${now - 3601}_backup`;
    await Promise.all(
      [stale, fresh, busy, unnamed].map((name) =>
        db.driver.execute(`create database ${name} template template0`),
      ),
    );
    const session = await db.connect(busy);
    const logged: string[] = [];
    try {
      await session.driver.query("select 1");

      await sweepStaleDatabases(db.driver, [prefix], (line) => {
        logged.push(line);
      });

      expect(logged).toStrictEqual([`dropped stale database "${stale}"`]);
      expect(await databaseExists(stale)).toBe(false);
      expect(await databaseExists(fresh)).toBe(true);
      expect(await databaseExists(busy)).toBe(true);
      expect(await databaseExists(unnamed)).toBe(true);
    } finally {
      await session.close();
      await Promise.all(
        [fresh, busy, unnamed].map((name) =>
          db.driver.execute(`drop database if exists ${name} with (force)`),
        ),
      );
    }
  });

  it("keeps a database exactly an hour old, and one whose name only ends like a swept one", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    const names = [
      `${prefix}${now - 3600}_55555555`,
      `${prefix}${now - 3601}_66666666_extra`,
      `${prefix}other${now - 3601}_77777777`,
    ];
    await Promise.all(
      names.map((name) => db.driver.execute(`create database ${name} template template0`)),
    );
    const logged: string[] = [];
    try {
      await sweepStaleDatabases(db.driver, [prefix], (line) => {
        logged.push(line);
      });

      expect(logged).toStrictEqual([]);
      expect(await Promise.all(names.map((name) => databaseExists(name)))).toStrictEqual([
        true,
        true,
        true,
      ]);
    } finally {
      vi.restoreAllMocks();
      await Promise.all(
        names.map((name) => db.driver.execute(`drop database if exists ${name} with (force)`)),
      );
    }
  });

  it.each([
    { membership: "no membership", grant: () => "", hex: "33333333" },
    {
      membership: "a NOINHERIT membership",
      grant: (owner: string, sweeper: string) => `grant ${owner} to ${sweeper} with inherit false;`,
      hex: "44444444",
    },
  ])(
    "leaves a stale database the role can't drop, with $membership in its owner",
    async ({ grant, hex }) => {
      const suffix = crypto.randomUUID().replaceAll("-", "");
      const sweeper = `smonn_db_sweeper_${suffix}`;
      const owner = `smonn_db_owner_${suffix}`;
      const theirs = `${prefix}${now - 3601}_${hex}`;
      await db.driver.execute(
        `create role ${sweeper} createdb; create role ${owner}; ${grant(owner, sweeper)}`,
      );
      await db.driver.execute(`create database ${theirs} owner ${owner} template template0`);
      try {
        await db.driver.session(async (session) => {
          await session.execute(`set role ${sweeper}`);
          const driver: Driver = { ...session, session: (fn) => fn(session) };

          await sweepStaleDatabases(driver, [prefix], () => {});
        });

        expect(await databaseExists(theirs)).toBe(true);
      } finally {
        await db.driver.execute(`drop database if exists ${theirs} with (force)`);
        await db.driver.execute(`drop role ${sweeper}; drop role ${owner};`);
      }
    },
  );
});
