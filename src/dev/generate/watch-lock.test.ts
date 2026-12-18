import { describe, expect, it, vi } from "vitest";
import {
  advisoryLockHolderPid,
  useTestDatabase,
} from "../../adapters/postgres-js/test-database.test-helper.ts";
import { sleep } from "../../runtime/internal/index.ts";
import { withDevLock } from "./dev-lock.ts";
import { WATCH_LOCK_KEY, WatcherLockedError, withWatchLock } from "./watch-lock.ts";

const db = useTestDatabase();

describe("withWatchLock", () => {
  it("refuses a second watcher while the first holds the lock, and frees it after", async () => {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const first = withWatchLock(db.driver, () => {
      held.resolve();
      return release.promise;
    });
    await held.promise;

    const second = withWatchLock(db.driver, () => Promise.resolve());
    await expect(second).rejects.toThrow(WatcherLockedError);
    await expect(second).rejects.toThrow(
      `can't watch: another generate --watch holds advisory lock ${WATCH_LOCK_KEY} on the Dev database`,
    );
    await expect(withDevLock(db.driver, "generate", () => Promise.resolve("ran"))).resolves.toBe(
      "ran",
    );
    release.resolve();
    await first;
    await expect(withWatchLock(db.driver, () => Promise.resolve("ran"))).resolves.toBe("ran");
  });
});

describe("withWatchLock and a lost session", () => {
  it("aborts the lost signal when the session's backend ends, and rejects once fn settles", async () => {
    const noticed = Promise.withResolvers<void>();
    const watching = withWatchLock(
      db.driver,
      async (lost) => {
        await new Promise((resolve) => {
          lost.addEventListener("abort", resolve, { once: true });
        });
        noticed.resolve();
        return "watched";
      },
      { pingMs: 20 },
    );
    const pid = await vi.waitFor(() => advisoryLockHolderPid(db.driver, WATCH_LOCK_KEY));
    await db.driver.query("select pg_terminate_backend($1::int)", [pid]);

    await noticed.promise;
    await expect(watching).rejects.toThrow(
      `stopped watching: lost the Dev database session that held advisory lock ${WATCH_LOCK_KEY}, so another generate --watch could start`,
    );
    await expect(withWatchLock(db.driver, () => Promise.resolve("ran"))).resolves.toBe("ran");
  });

  it("keeps the signal unaborted while the session lives", async () => {
    let aborted: boolean | undefined;
    await withWatchLock(
      db.driver,
      async (lost) => {
        await sleep(100, undefined);
        aborted = lost.aborted;
      },
      { pingMs: 20 },
    );
    expect(aborted).toBe(false);
  });
});
