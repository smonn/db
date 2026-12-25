import { describe, expect, it } from "vitest";
import type { Driver, QueryResult, Session } from "../../runtime/ports/index.ts";
import { withWatchLock } from "./watch-lock.ts";

function refuse(): Promise<never> {
  return Promise.reject(new Error("the watcher lock's session sent something unexpected"));
}

/** A Driver with no database, which grants the watcher lock and answers each `select 1` with `ping`. */
function watchLockDriver(ping: () => Promise<QueryResult>): Driver {
  const session: Session = {
    query(text) {
      if (text.includes("pg_try_advisory_lock")) {
        return Promise.resolve({ rows: [{ locked: true }], count: 1 });
      }
      return text === "select 1" ? ping() : refuse();
    },
    execute: refuse,
    transaction: refuse,
  };
  return { ...session, session: (fn) => fn(session) };
}

describe("withWatchLock's ping", () => {
  it("rejects with the failed ping's error as the cause", async () => {
    const failure = new Error("connection closed");

    const watching = withWatchLock(
      watchLockDriver(() => Promise.reject(failure)),
      (lost) =>
        new Promise<void>((resolve) => {
          lost.addEventListener("abort", () => {
            resolve();
          });
        }),
      { pingMs: 1 },
    );

    await expect(watching).rejects.toHaveProperty("cause", failure);
  });

  it("gives the session back only once the ping in flight has settled", async () => {
    const pinged = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<QueryResult>();
    const events: string[] = [];
    const watching = withWatchLock(
      watchLockDriver(() => {
        pinged.resolve();
        return answer.promise.finally(() => {
          events.push("ping settled");
        });
      }),
      () => pinged.promise,
      { pingMs: 1 },
    ).then(() => {
      events.push("session given back");
    });
    await pinged.promise;
    // Enough turns for a call that doesn't wait for the ping to settle first.
    await new Promise((resolve) => {
      setImmediate(resolve);
    });

    answer.resolve({ rows: [], count: 0 });
    await watching;

    expect(events).toStrictEqual(["ping settled", "session given back"]);
  });
});
