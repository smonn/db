import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Driver, Queryable } from "../../runtime/ports/index.ts";
import { postgresJsDriver } from "./driver.ts";
import { useTestDatabase } from "./test-database.test-helper.ts";
import { postgresJsConnection, postgresJsTypes } from "./value-types.ts";

const db = useTestDatabase();
const stale = "cached plan must not change result type";
type Send = (target: Queryable) => Promise<unknown>;

// The README's "Changing types under a live pool" states what these show.
describe("postgresJsDriver when DDL changes a type under its cached statements", () => {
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

  it("writes to a retyped column", async () => {
    const insert = "insert into retyped values ($1) returning v";
    await db.driver.execute("create table retyped (v integer)");
    await driver.query(insert, [1]);
    await db.driver.execute("alter table retyped alter v type text");

    await expect(driver.query(insert, ["a"])).resolves.toMatchObject({ rows: [{ v: "a" }] });
  });

  it("writes and reads a column of a recreated enum", async () => {
    const create = "create type swapped as enum ('a'); create table swapped_rows (v swapped)";
    const insert = "insert into swapped_rows values ($1) returning v";
    const select = "select v from swapped_rows";
    await db.driver.execute(create);
    await driver.query(insert, ["a"]);
    await driver.query(select);
    await db.driver.execute(`drop table swapped_rows; drop type swapped; ${create}`);

    await expect(driver.query(insert, ["a"])).resolves.toMatchObject({ rows: [{ v: "a" }] });
    await expect(driver.query(select)).resolves.toMatchObject({ rows: [{ v: "a" }] });
  });

  it("fails the first transaction that reuses a stale statement, and not the next", async () => {
    const insert = "insert into retyped_tx values ($1) returning v";
    await db.driver.execute("create table retyped_tx (v integer)");
    await driver.query(insert, [1]);
    await db.driver.execute("alter table retyped_tx alter v type text");
    const write = () => driver.transaction((tx) => tx.query(insert, ["a"]));

    await expect(write()).rejects.toThrow("invalid input syntax for type integer");
    await expect(write()).resolves.toMatchObject({ rows: [{ v: "a" }] });
  });

  it.each([
    ["a longer varchar", "varchar(10)", "varchar(20)"],
    ["a wider numeric", "numeric(5,2)", "numeric(10,2)"],
    ["a timestamptz without its precision", "timestamptz(3)", "timestamptz"],
    ["a domain over the column's type", "integer", "wrapped_int"],
    ["another collation", "text", 'text collate "C"'],
  ])("reads a column retyped to %s, in and out of a session", async (_name, before, after) => {
    const create = (table: string) =>
      `create table ${table} (v ${before}); insert into ${table} values (null)`;
    await db.driver.execute(
      `drop table if exists resized, resized_session; drop domain if exists wrapped_int; create domain wrapped_int as integer; ${create("resized")}; ${create("resized_session")}`,
    );
    const select = `select v from resized -- ${after}`;
    const selectInSession = `select v from resized_session -- ${after}`;
    await driver.query(select);
    await driver.query(selectInSession);
    await db.driver.execute(
      `alter table resized alter v type ${after}; alter table resized_session alter v type ${after}`,
    );

    await expect(driver.query(select)).resolves.toMatchObject({ rows: [{ v: null }] });
    await expect(
      driver.session((session) => session.query(selectInSession)),
    ).resolves.toMatchObject({ rows: [{ v: null }] });
  });

  it("reads a renamed column through select *", async () => {
    await db.driver.execute("create table renamed (v integer); insert into renamed values (1)");
    await driver.query("select * from renamed");
    await db.driver.execute("alter table renamed rename v to w");

    await expect(driver.query("select * from renamed")).resolves.toMatchObject({
      rows: [{ w: 1 }],
    });
  });

  it("reads a column of a recreated domain", async () => {
    const create =
      "create domain positive as integer; create table scores (v positive); insert into scores values (1)";
    const select = "select v from scores";
    await db.driver.execute(create);
    await driver.query(select);
    await db.driver.execute(`drop table scores; drop domain positive; ${create}`);

    await expect(driver.query(select)).resolves.toMatchObject({ rows: [{ v: 1 }] });
  });

  it("fails the first transaction that reads a resized column, and not the next", async () => {
    const select = "select v from resized_tx";
    await db.driver.execute("create table resized_tx (v varchar(10))");
    await driver.query(select);
    await db.driver.execute("alter table resized_tx alter v type varchar(20)");
    const read = () => driver.transaction((tx) => tx.query(select));

    await expect(read()).rejects.toThrow(stale);
    await expect(read()).resolves.toMatchObject({ rows: [] });
  });

  it("fails a transaction once for each stale statement in it", async () => {
    const first = "select v from resized_twice";
    const second = "select v as w from resized_twice";
    await db.driver.execute("create table resized_twice (v varchar(10))");
    await driver.query(first);
    await driver.query(second);
    await db.driver.execute("alter table resized_twice alter v type varchar(20)");
    const read = () =>
      driver.transaction(async (tx) => {
        await tx.query(first);
        await tx.query(second);
      });

    await expect(read()).rejects.toThrow(stale);
    await expect(read()).rejects.toThrow(stale);
    await expect(read()).resolves.toBeUndefined();
  });

  // Running the insert again here would put it after the update (porsager/postgres#1438).
  it.each([
    ["in a session", "behind_session", (run: Send) => driver.session(run)],
    ["on a pool of one connection", "behind_pool", (run: Send) => run(driver)],
  ])(
    "fails a stale insert with an update sent behind it %s, and not the next",
    async (_name, table, on) => {
      const insert = `insert into ${table} values ($1) returning v`;
      const update = `update ${table} set v = 'b'`;
      await db.driver.execute(`create table ${table} (v varchar(10))`);
      await driver.query(insert, ["a"]);
      await driver.query(update);
      await db.driver.execute(`truncate ${table}; alter table ${table} alter v type varchar(20)`);
      const write = () =>
        on((target) => Promise.allSettled([target.query(insert, ["a"]), target.query(update)]));

      await expect(write()).resolves.toMatchObject([
        { status: "rejected", reason: { message: stale } },
        { status: "fulfilled", value: { count: 0 } },
      ]);
      await expect(write()).resolves.toMatchObject([
        { status: "fulfilled", value: { rows: [{ v: "a" }] } },
        { status: "fulfilled", value: { count: 1 } },
      ]);
    },
  );

  it("converts a param to the column's old type until the connection closes", async () => {
    const insert = "insert into reworded values ($1)";
    const written = "select v from reworded";
    await db.driver.execute("create table reworded (v integer)");
    await driver.query(insert, ["7"]);
    await db.driver.execute("alter table reworded alter v type text; truncate reworded");

    await driver.query(insert, ["001"]);
    await expect(db.driver.query(written)).resolves.toMatchObject({ rows: [{ v: "1" }] });
    await sql.close();
    await db.driver.execute("truncate reworded");
    await driver.query(insert, ["001"]);
    await expect(db.driver.query(written)).resolves.toMatchObject({ rows: [{ v: "001" }] });
  });
});

describe("postgresJsDriver binding booleans and bigints where the query names no type", () => {
  it.each([
    ["select $1 as v", [true], true],
    ["select $1 as v", [5n], 5n],
    ["select $1 < $2 as v", [9n, 10n], true],
    ["select greatest($1, $2) as v", [9n, 10n], 10n],
    ["select 3 * $1 as v", [5_000_000_000n], 15_000_000_000n],
    ["select coalesce(null, $1) as v", [false], false],
    ["select jsonb_build_object('a', $1) as v", [true], { a: true }],
  ])("%s", async (text, params, v) => {
    await expect(db.driver.query(text, params)).resolves.toMatchObject({ rows: [{ v }] });
  });

  it("compares a bigint past the integer range with an integer column", async () => {
    await db.driver.execute("create table counted (v integer); insert into counted values (1)");

    await expect(
      db.driver.query("select v from counted where v < $1", [5_000_000_000n]),
    ).resolves.toMatchObject({ rows: [{ v: 1 }] });
  });
});

describe("postgresJsDriver binding bytes", () => {
  const bytes = Uint8Array.of(0, 255, 1);

  it("writes them to a domain created after the pool loaded its types", async () => {
    const pool = db.ownPool({ max: 1 });
    await db.driver.execute("create type met as enum ('a'); create table meets (v met)");
    await pool.query("insert into meets values ($1)", ["a"]);
    await db.driver.execute("create domain late as bytea; create table blobs (v late)");

    await expect(
      pool.query("insert into blobs values ($1) returning v", [bytes]),
    ).resolves.toMatchObject({ rows: [{ v: bytes }] });
  });

  it("binds them as bytea where the query names no type", async () => {
    await expect(db.driver.query("select $1 as v", [bytes])).resolves.toMatchObject({
      rows: [{ v: bytes }],
    });
  });
});
