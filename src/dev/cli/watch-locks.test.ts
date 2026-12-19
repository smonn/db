import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { nodeFileSystem } from "../../adapters/node/index.ts";
import {
  advisoryLockHolderPid,
  backendPid,
  untilMigrationLockAttempted,
  useTestDatabase,
} from "../../adapters/postgres-js/test-database.test-helper.ts";
import { acquireMigrationLock } from "../../runtime/internal/index.ts";
import {
  commit,
  DevDatabaseLockedError,
  WATCH_LOCK_KEY,
  WatcherLockedError,
} from "../generate/index.ts";
import { errorOf, errorsOf, QUIET_FOR_MS, useWatchProject } from "./watch.test-helper.ts";

const db = useTestDatabase();
const project = useWatchProject(db);

// The key generate, commit, and reset share, held here as a commit or reset would.
const DEV_LOCK_KEY = "7666632338";

describe("watch and the locks", () => {
  it("refuses a second watcher at start, and the first keeps watching", async () => {
    const first = project.startWatch();
    await first.untilRuns(1);

    const second = project.startWatch();
    await expect(second.watching).rejects.toThrow(WatcherLockedError);

    const run = await first.runAfter(() => project.writeTable("id: c.integer(), name: c.text()"));
    expect(run).toMatchObject({ ok: true });
    expect(second.runs).toStrictEqual([]);
  });

  it("fails a run that overlaps a commit or reset, and commit's writes start a fresh run", async () => {
    const watching = project.startWatch();
    await watching.quiet();

    await db.driver.session(async (holder) => {
      await holder.query(`select pg_advisory_lock(${DEV_LOCK_KEY})`);
      const locked = await watching.runAfter(() =>
        project.writeTable("id: c.integer(), name: c.text()"),
      );
      expect(errorOf(locked)).toBeInstanceOf(DevDatabaseLockedError);
    });
    expect(await project.columnsOfWidgets()).toStrictEqual(["id"]);
    const written = await watching.runAfter(() =>
      project.writeTable("id: c.integer(), label: c.text()"),
    );
    expect(written).toMatchObject({ ok: true, result: { file: "written" } });

    let path = "";
    const before = await watching.quiet();
    ({ path } = await commit({
      driver: db.driver,
      fileSystem: nodeFileSystem(),
      migrations: project.migrations,
      slug: "widgets",
      accept: [],
    }));
    await watching.quiet();

    // A run that begins while commit still holds the Dev lock may fail, but only on the lock.
    const after = watching.runs.slice(before);
    const last = after.at(-1);
    const earlier = errorsOf(after.slice(0, -1));
    expect(earlier.map((error) => error instanceof DevDatabaseLockedError)).toStrictEqual(
      earlier.map(() => true),
    );
    expect(after.some((run) => run.changes.includes(path))).toBe(true);
    expect(errorsOf(after.slice(-1))).toStrictEqual([]);
    expect(last).toMatchObject({ ok: true, result: { file: "absent", sql: undefined } });
  });

  it("stops a wait for the migrator's lock when the signal aborts, and reports no run", async () => {
    await db.driver.session(async (holder) => {
      await acquireMigrationLock(holder);
      const watching = project.startWatch();
      await untilMigrationLockAttempted(db.driver, {
        holderPid: await backendPid(holder),
      });

      await watching.stop();

      expect(watching.runs).toStrictEqual([]);
      expect(watching.lines).toContain("waiting for the migrator's lock");
    });
  });
});

const LOST = "stopped watching: lost the Dev database session";

async function endLockSession(): Promise<void> {
  const pid = await advisoryLockHolderPid(db.driver, WATCH_LOCK_KEY);
  await db.driver.query("select pg_terminate_backend($1::int)", [pid]);
}

describe("watch and a lost lock session", () => {
  it("stops watching and rejects when its lock's session ends while idle", async () => {
    const watching = project.startWatch({ lockPingMs: 20 });
    const count = await watching.quiet();

    await endLockSession();

    await expect(watching.watching).rejects.toThrow(LOST);
    await project.writeTable("id: c.integer(), name: c.text()");
    await delay(QUIET_FOR_MS);
    expect(watching.runs).toHaveLength(count);
  });

  it("lets the run in flight finish and report before it rejects", async () => {
    const real = nodeFileSystem();
    let ending: Promise<void> | undefined;
    const watching = project.startWatch({
      lockPingMs: 20,
      // The session ends once the first run holds its locks and has written current.sql.
      fileSystem: {
        ...real,
        async writeFile(path, content) {
          await real.writeFile(path, content);
          ending ??= endLockSession();
        },
      },
    });

    await expect(watching.watching).rejects.toThrow(LOST);
    await ending;
    // macOS can report a write made before the watchers started, and its rerun can begin before
    // the next ping, so only the first run is pinned.
    expect(watching.runs[0]).toMatchObject({ ok: true, result: { file: "written" } });
    expect(await project.columnsOfWidgets()).toStrictEqual(["id"]);
  });

  it("stops a wait for the migrator's lock when its lock's session ends", async () => {
    await db.driver.session(async (holder) => {
      await acquireMigrationLock(holder);
      const watching = project.startWatch({ lockPingMs: 20 });
      await untilMigrationLockAttempted(db.driver, { holderPid: await backendPid(holder) });

      await endLockSession();

      await expect(watching.watching).rejects.toThrow(LOST);
      expect(watching.runs).toStrictEqual([]);
    });
  });
});
