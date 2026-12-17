import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Driver } from "../../runtime/ports/index.ts";
import { postgresJsDriver } from "./driver.ts";
import { useTestDatabase } from "./test-database.test-helper.ts";
import { postgresJsConnection, postgresJsTypes } from "./value-types.ts";

const db = useTestDatabase();
const stale = "cached plan must not change result type";

// A stale statement resent behind a later statement on its connection would run outside the
// transaction or session state it was sent in.
describe("postgresJsDriver on a pool of one connection when a cached statement goes stale", () => {
  let sql: Sql;
  let driver: Driver;

  beforeAll(() => {
    sql = postgres(db.url, {
      max: 1,
      onnotice: () => {},
      types: postgresJsTypes,
      connection: postgresJsConnection,
    });
    driver = postgresJsDriver(sql);
  });
  afterAll(() => sql.end());

  it("doesn't resend a stale statement after a transaction's commit was sent", async () => {
    const insert = "insert into committed values ($1) returning v";
    await db.driver.execute("create table committed (v varchar(10))");
    await driver.query(insert, ["kept"]);
    await db.driver.execute("alter table committed alter v type varchar(20)");
    const outcomes: Promise<unknown>[] = [];

    await expect(
      driver.transaction((tx) => {
        outcomes.push(tx.query(insert, ["lost"]).catch((error: unknown) => error));
        return Promise.resolve();
      }),
    ).rejects.toThrow("transaction rolled back at commit");
    await expect(outcomes[0]).resolves.toMatchObject({ message: stale });
    await expect(db.driver.query("select v from committed")).resolves.toMatchObject({
      rows: [{ v: "kept" }],
    });
  });

  it("doesn't resend a session's stale statement after the session's reset", async () => {
    const insert = "insert into placed values ($1) returning v";
    await db.driver.execute(
      "create schema elsewhere; create table placed (v varchar(10)); create table elsewhere.placed (v varchar(20))",
    );
    await driver.query(insert, ["kept"]);
    const outcomes: Promise<unknown>[] = [];

    await driver.session(async (session) => {
      await session.execute("set search_path = elsewhere");
      outcomes.push(session.query(insert, ["moved"]).catch((error: unknown) => error));
    });
    await expect(outcomes[0]).resolves.toMatchObject({ message: stale });
    await expect(db.driver.query("select v from placed")).resolves.toMatchObject({
      rows: [{ v: "kept" }],
    });
  });

  it("doesn't resend a stale statement after a rollback sent behind it on the pool", async () => {
    const insert = "insert into pooled values ($1) returning v";
    await db.driver.execute("create table pooled (v varchar(10))");
    await driver.query(insert, ["kept"]);
    await db.driver.execute("alter table pooled alter v type varchar(20)");

    const outcomes = await Promise.allSettled([
      driver.execute("begin"),
      driver.query(insert, ["lost"]),
      driver.execute("rollback"),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toStrictEqual([
      "fulfilled",
      "rejected",
      "fulfilled",
    ]);
    await expect(db.driver.query("select v from pooled")).resolves.toMatchObject({
      rows: [{ v: "kept" }],
    });
  });

  it("doesn't resend a stale statement on the pool after a session took its connection", async () => {
    const insert = "insert into handed values ($1) returning v";
    await db.driver.execute("create table handed (v varchar(10))");
    await driver.query(insert, ["kept"]);
    await db.driver.execute("alter table handed alter v type varchar(20)");
    // Holds the session's first statement until the stale statement has failed.
    const { promise: failed, resolve } = Promise.withResolvers<void>();
    const unsafe = sql.unsafe.bind(sql);
    vi.spyOn(sql, "unsafe").mockImplementationOnce((...args) => {
      const query = unsafe(...args);
      query.catch(() => {
        resolve();
      });
      return query;
    });

    const pending = driver.query(insert, ["lost"]).catch((error: unknown) => error);
    await driver.session(async (session) => {
      await failed;
      await session.execute("delete from handed");
    });
    await expect(pending).resolves.toMatchObject({ message: stale });
    await expect(db.driver.query("select v from handed")).resolves.toMatchObject({ rows: [] });
  });
});

describe("postgresJsDriver on a pool of several connections when DDL changes a type", () => {
  it("resends each stale statement while others are in flight", async () => {
    const pool = db.ownPool({ max: 4 });
    const insert = "insert into crowded values ($1) returning v";
    const writes = (from: number) =>
      Promise.all(Array.from({ length: 8 }, (_, i) => pool.query(insert, [String(from + i)])));
    await db.driver.execute("create table crowded (v varchar(10))");
    await writes(0);
    await db.driver.execute("alter table crowded alter v type varchar(20)");

    await expect(writes(8)).resolves.toHaveLength(8);
    await expect(db.driver.query("select v from crowded")).resolves.toMatchObject({ count: 16 });
  });
});
