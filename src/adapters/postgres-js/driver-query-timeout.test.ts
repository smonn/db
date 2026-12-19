import postgres, { type ReservedSql, type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Driver } from "../../runtime/ports/index.ts";
import { postgresJsDriver } from "./driver.ts";
import { leasing } from "./leasing.test-helper.ts";
import { startTcpProxy, type TcpProxy } from "./tcp-proxy.test-helper.ts";
import { useTestDatabase } from "./test-database.test-helper.ts";
import { postgresJsConnection, postgresJsTypes } from "./value-types.ts";

const db = useTestDatabase();
const slow = "select pg_sleep(30)";
const pid = "select pg_backend_pid() as pid";
const served = { rows: [{ one: 1 }] };
const canceled = { code: "QUERY_TIMEOUT", cause: { code: "57014" } };
const unanswered = { code: "QUERY_TIMEOUT", cause: { code: "CANCEL_UNANSWERED" } };

// A pool of one connection hangs its next query if the driver kept the connection.
function open(url: string): Sql {
  return postgres(url, {
    max: 1,
    onnotice: () => {},
    query_timeout: 0.3,
    cancel_timeout: 1,
    types: postgresJsTypes,
    connection: postgresJsConnection,
  });
}

// query_timeout also covers the wait for a connection, so the reconnect after a thaw can outlast
// one attempt. Retrying within a bound still fails if the pool stays stuck on the frozen connection.
function isTimeout(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "QUERY_TIMEOUT";
}

async function retryingTimeouts(driver: Driver, deadline = Date.now() + 5000) {
  try {
    return await driver.query("select 1 as one");
  } catch (error) {
    if (!isTimeout(error) || Date.now() >= deadline) throw error;
    return retryingTimeouts(driver, deadline);
  }
}

describe("postgresJsDriver when the server cancels a statement past query_timeout", () => {
  const sql = open(db.url);
  // Each script of the driver's that starts with a rollback runs the next of these instead.
  let swaps: string[] = [];
  let driver: Driver;

  beforeAll(() => {
    const reserve = sql.reserve.bind(sql);
    const standIn = async (): Promise<ReservedSql> => {
      const reserved = await reserve();
      const unsafe = reserved.unsafe.bind(reserved);
      vi.spyOn(reserved, "unsafe").mockImplementation((text, ...rest) =>
        unsafe(text.includes("rollback") ? (swaps.shift() ?? text) : text, ...rest),
      );
      return reserved;
    };
    vi.spyOn(sql, "reserve").mockImplementation(() => leasing(standIn()));
    driver = postgresJsDriver(sql);
  });
  afterAll(() => sql.end({ timeout: 0 }));

  it("closes a connection whose reset was canceled", async () => {
    swaps = [slow];
    const { rows } = await driver.session((session) => session.query(pid));
    expect(swaps).toStrictEqual([]);
    expect((await driver.query(pid)).rows).not.toStrictEqual(rows);
  });

  it("releases a connection whose reset and close were both canceled", async () => {
    swaps = [slow, slow];
    await expect(driver.session(() => Promise.resolve())).rejects.toMatchObject(canceled);
    expect(swaps).toStrictEqual([]);
    await expect(driver.query("select 1 as one")).resolves.toMatchObject(served);
  });

  it("rolls back a transaction whose statement was canceled", async () => {
    await db.driver.execute("create table timed_out (v integer)");
    const failed = driver.transaction(async (tx) => {
      await tx.query("insert into timed_out values (1)");
      await tx.query(slow);
    });
    await expect(failed).rejects.toMatchObject(canceled);
    await expect(driver.query("select * from timed_out")).resolves.toMatchObject({ count: 0 });
  });
});

describe("postgresJsDriver when the server never answers a statement past query_timeout", () => {
  let proxy: TcpProxy;
  let sql: Sql;
  let driver: Driver;

  beforeAll(async () => {
    proxy = await startTcpProxy(db.url);
    sql = open(proxy.url);
    driver = postgresJsDriver(sql);
  });
  afterAll(async () => {
    await sql.end({ timeout: 0 });
    await proxy.close();
  });

  it("rejects a transaction with the timeout", async () => {
    let frozen: unknown;
    const failed = driver.transaction(async (tx) => {
      frozen = (await tx.query(pid)).rows;
      proxy.freeze();
      await tx.query("select 2");
    });
    await expect(failed).rejects.toMatchObject(unanswered);
    proxy.thaw();
    await expect(retryingTimeouts(driver)).resolves.toMatchObject(served);
    expect((await driver.query(pid)).rows).not.toStrictEqual(frozen);
  });

  it("resolves a session whose reset went unanswered", async () => {
    let frozen: unknown;
    const session = driver.session(async (held) => {
      frozen = (await held.query(pid)).rows;
      proxy.freeze();
      return "done";
    });
    await expect(session).resolves.toBe("done");
    proxy.thaw();
    await expect(retryingTimeouts(driver)).resolves.toMatchObject(served);
    expect((await driver.query(pid)).rows).not.toStrictEqual(frozen);
  });
});
