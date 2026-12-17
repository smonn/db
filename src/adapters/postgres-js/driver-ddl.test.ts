import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Driver } from "../../runtime/ports/index.ts";
import { postgresJsDriver } from "./driver.ts";
import { useTestDatabase } from "./test-database.test-helper.ts";
import { postgresJsConnection, postgresJsTypes } from "./value-types.ts";

const db = useTestDatabase();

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

  it("fails every select of a recreated domain's column until the connection closes", async () => {
    const create = "create domain positive as integer; create table scores (v positive)";
    const select = "select v from scores";
    const stale = "cached plan must not change result type";
    await db.driver.execute(create);
    await driver.query(select);
    await db.driver.execute(`drop table scores; drop domain positive; ${create}`);

    await expect(driver.query(select)).rejects.toThrow(stale);
    await expect(driver.query(select)).rejects.toThrow(stale);
    await sql.close();
    await expect(driver.query(select)).resolves.toMatchObject({ rows: [] });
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
