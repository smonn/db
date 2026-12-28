import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import type { Driver, Queryable } from "../../runtime/ports/index.ts";
import type { Rename } from "../catalog/index.ts";
import { withRenames } from "./shadow-renames.ts";

const db = useTestDatabase();

beforeEach(async () => {
  await db.driver.execute(`
    drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;
    create table public.users (id integer);
    create table public.orders (id integer);`);
});

const renames: Rename[] = [
  { kind: "table", schema: "public", name: "people", was: "users" },
  { kind: "table", schema: "public", name: "sales", was: "orders" },
];

const failedRead = (_tx: Queryable): Promise<string> => Promise.reject(new Error("read failed"));

describe("withRenames", () => {
  it("runs no script when there are no renames", async () => {
    const executed: string[] = [];
    const spy: Driver = {
      ...db.driver,
      transaction: (fn) =>
        db.driver.transaction((tx) =>
          fn({
            query: (text, params) => tx.query(text, params),
            execute: (script) => {
              executed.push(script);
              return tx.execute(script);
            },
          }),
        ),
    };

    expect(await withRenames(spy, [], () => Promise.resolve("read"))).toBe("read");
    expect(executed).toStrictEqual([]);
  });

  it("gives the error of a transaction that fails after the read", async () => {
    const failing: Driver = {
      ...db.driver,
      transaction: async (fn) => {
        await fn({
          query: () => Promise.reject(new Error("unused")),
          execute: () => Promise.resolve(),
        }).catch(() => {});
        throw new Error("rollback failed");
      },
    };

    await expect(withRenames(failing, [], () => Promise.resolve("read"))).rejects.toThrow(
      "rollback failed",
    );
  });

  it("gives the error of a read that fails", async () => {
    await expect(withRenames(db.driver, renames, failedRead)).rejects.toThrow("read failed");
  });
});
