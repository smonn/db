import { once } from "node:events";
import { setImmediate, setTimeout } from "node:timers/promises";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MIGRATION_LOCK_KEY } from "../../runtime/internal/index.ts";
import {
  explainConnectionError,
  terminateBackendRunning,
  testServerUrl,
  useTestDatabase,
  whileMigrationLockHeld,
} from "./test-database.test-helper.ts";

const db = useTestDatabase();

async function unhandledRejectionsDuring(run: () => Promise<unknown>): Promise<unknown[]> {
  const reasons: unknown[] = [];
  const record = (reason: unknown): void => {
    reasons.push(reason);
  };
  process.on("unhandledRejection", record);
  try {
    await run().catch(() => {});
    await setImmediate();
  } finally {
    process.off("unhandledRejection", record);
  }
  return reasons;
}

async function connectError(url: string): Promise<unknown> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`select 1`;
    return undefined;
  } catch (error) {
    return error;
  } finally {
    await sql.end();
  }
}

describe("explainConnectionError", () => {
  it("names DATABASE_URL's host and port when the server rejects the login", async () => {
    const url = new URL(testServerUrl());
    url.password = "wrong-password";
    const error = await connectError(url.href);

    expect(explainConnectionError(error, url.href)).toStrictEqual(
      new Error(
        `DATABASE_URL's server at ${url.host} rejected the login (password authentication failed for user "${url.username}"); another server may hold that port`,
        { cause: error },
      ),
    );
  });

  it("passes other errors through unchanged", () => {
    const error = new Error("boom");
    expect(explainConnectionError(error, "postgres://localhost:54318/postgres")).toBe(error);
  });
});

const failing = (): Promise<never> => Promise.reject(new Error("contender failed"));

describe("whileMigrationLockHeld", () => {
  it("waits for a slow contender to try the lock before it counts the queue", async () => {
    const blockingAfterDelay = async (): Promise<void> => {
      await setTimeout(400);
      await db.driver.session(async (session) => {
        await session.query(`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`);
      });
    };

    const held = await whileMigrationLockHeld(db.driver, blockingAfterDelay);

    expect(held.queued).toBe(1);
    expect(held.finishedWhileHeld).toBe(false);
  });

  it("keeps the lock until an aborted contender settles", async () => {
    const controller = new AbortController();
    const tryLock = `select pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) as locked`;
    const contender = (): Promise<unknown> =>
      db.driver.session(async (session) => {
        const aborted = once(controller.signal, "abort");
        await session.query(tryLock);
        await aborted;
        return (await session.query(tryLock)).rows[0]?.["locked"];
      });

    const held = await whileMigrationLockHeld(db.driver, contender, controller);

    expect(held.result).toBe(false);
  });

  it("rejects with the contender's error", async () => {
    await expect(whileMigrationLockHeld(db.driver, failing)).rejects.toThrow("contender failed");
  });

  it("leaves no unhandled rejection when the contender rejects while the lock is held", async () => {
    const reasons = await unhandledRejectionsDuring(() =>
      whileMigrationLockHeld(db.driver, failing),
    );

    expect(reasons).toStrictEqual([]);
  });
});

describe("terminateBackendRunning", () => {
  it("gives up when no backend runs the statement", async () => {
    await expect(terminateBackendRunning(db.driver, "pg_sleep(31)")).rejects.toThrow(
      'no backend ran "pg_sleep(31)"',
    );
  });
});

describe("testServerUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns DATABASE_URL when set", () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.test/db");
    expect(testServerUrl()).toBe("postgres://example.test/db");
  });

  it.each([
    ["empty", ""],
    ["unset", undefined],
  ])("points at test-db.ts when DATABASE_URL is %s", (_label, value) => {
    vi.stubEnv("DATABASE_URL", value);
    expect(() => testServerUrl()).toThrow("node scripts/test-db.ts");
  });
});
