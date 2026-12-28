import { beforeEach, expect, it, vi } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import type { Scan } from "../diff/index.ts";
import { unmodeledBlockers } from "./blockers.ts";
import { blockersIn } from "./dev-diff.ts";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";
import { withRollback, withScanSavepoint } from "./rollback.ts";

const db = useTestDatabase();
const scans: readonly Scan[] = [
  { walk: "rename", sql: "alter table public.users rename to users_old;" },
  { walk: "drop", object: { type: "table", names: ["public", "users_old"], args: [] } },
];

beforeEach(async () => {
  await db.driver.execute(`
    drop schema public cascade; create schema public;
    create table public.users (id integer);
    create table public.commits (id integer);`);
});

async function expectOnlyOuterWrite(): Promise<void> {
  const { rows } = await db.driver.query(`
    select id, to_regclass('public.users') is not null as original,
      to_regclass('public.users_old') is not null as renamed from public.commits`);
  expect(rows).toStrictEqual([{ id: 1, original: true, renamed: false }]);
}

it("rolls back the scan before the caller catches a read error and commits", async () => {
  const failure = new Error("read failed");
  await db.driver.transaction(async (tx) => {
    await expect(
      withScanSavepoint(tx, async (scan) => {
        await unmodeledBlockers(scan, [], scans);
        throw failure;
      }),
    ).rejects.toBe(failure);
    await tx.execute("insert into public.commits values (1)");
  });

  await expectOnlyOuterWrite();
});

it("returns the read result and rolls back its rename before commit", async () => {
  await db.driver.transaction(async (tx) => {
    const result = await withScanSavepoint(tx, async (scan) => {
      await unmodeledBlockers(scan, [], scans);
      return "read";
    });
    expect(result).toBe("read");
    await tx.execute("insert into public.commits values (1)");
  });

  await expectOnlyOuterWrite();
});

it("rolls back the outer rename when a nested scan has already rolled back", async () => {
  const failure = new Error("read failed");
  await db.driver.transaction(async (tx) => {
    await expect(
      withScanSavepoint(tx, async (scan) => {
        await unmodeledBlockers(scan, [], scans);
        await blockersIn(scan, [], []);
        throw failure;
      }),
    ).rejects.toBe(failure);
    await tx.execute("insert into public.commits values (1)");
  });

  await expectOnlyOuterWrite();
});

it("cannot rename through a scan handle returned to the committing transaction", async () => {
  const error = await db.driver.transaction(async (tx) => {
    const escaped = await withScanSavepoint(tx, (scan) => Promise.resolve(scan));
    const result = await unmodeledBlockers(escaped, [], scans).catch((cause: unknown) => cause);
    await tx.execute("insert into public.commits values (1)");
    return result;
  });

  await expectOnlyOuterWrite();
  expect(error).toEqual(new Error("rollback transaction has ended"));
});

it("refuses queries through a handle returned from the Shadow transaction", async () => {
  const escaped = await withRollback(db.driver, (scan) => Promise.resolve(scan));
  await expect(escaped.query("select 1")).rejects.toThrow("rollback transaction has ended");
});

it("surfaces a failed rollback even when the read rejects", async () => {
  const tx = emptyDatabase();
  const failure = new Error("rollback failed");
  await expect(
    withScanSavepoint(tx, () => {
      vi.spyOn(tx, "execute").mockRejectedValueOnce(failure);
      return Promise.reject(new Error("read failed"));
    }),
  ).rejects.toBe(failure);
});
