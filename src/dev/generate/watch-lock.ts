import { sleep } from "../../runtime/internal/index.ts";
import type { Driver, Session } from "../../runtime/ports/index.ts";

// "SMONNDBWATCH" on a phone keypad, unlike the Dev and migrator keys.
export const WATCH_LOCK_KEY = "766663292824";

const PING_MS = 5000;

/** Another `generate --watch` holds the watcher's advisory lock on the Dev database. */
export class WatcherLockedError extends Error {
  readonly lock = "watch";
}

export type WatchLockOptions = {
  /** How often to check the lock's session, in milliseconds. */
  readonly pingMs?: number | undefined;
};

/**
 * Runs `fn` while holding the watcher's session `pg_try_advisory_lock`, so a second watcher on the
 * Dev database fails at start: it is almost always a forgotten terminal. The lock holds one
 * connection for as long as `fn` runs, and each run takes the Dev lock on another.
 *
 * A `select 1` on the lock's session every `pingMs` checks that it lives. When one fails, `lost`
 * aborts and, once `fn` settles, the call rejects with an error saying so. It never takes the
 * lock again, since a second watcher may have taken it in between.
 */
export function withWatchLock<T>(
  driver: Driver,
  fn: (lost: AbortSignal) => Promise<T>,
  { pingMs = PING_MS }: WatchLockOptions = {},
): Promise<T> {
  return driver.session(async (session) => {
    const {
      rows: [row],
    } = await session.query(`select pg_try_advisory_lock(${WATCH_LOCK_KEY}) as locked`);
    if (row!["locked"] !== true) {
      throw new WatcherLockedError(
        `can't watch: another generate --watch holds advisory lock ${WATCH_LOCK_KEY} on the Dev database`,
      );
    }
    const lost = new AbortController();
    const done = new AbortController();
    const pinging = ping(session, pingMs, done.signal).catch((error: unknown) => {
      lost.abort(error);
    });
    let result: T;
    try {
      result = await fn(lost.signal);
    } finally {
      done.abort();
      await pinging;
    }
    if (lost.signal.aborted) {
      throw new Error(
        `stopped watching: lost the Dev database session that held advisory lock ${WATCH_LOCK_KEY}, so another generate --watch could start`,
        { cause: lost.signal.reason },
      );
    }
    return result;
  });
}

/** Sends `select 1` on `session` every `ms` until `signal` aborts, and rejects when one fails. */
function ping(session: Session, ms: number, signal: AbortSignal): Promise<void> {
  // One promise for the whole watch, so a long one builds no chain of pending ones.
  return new Promise((resolve, reject) => {
    const next = (): void => {
      sleep(ms, signal)
        .then(async () => {
          if (signal.aborted) {
            resolve();
            return;
          }
          await session.query("select 1");
          next();
        })
        .catch(reject);
    };
    next();
  });
}
