import { beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import { defineDatabase, defineDomain, defineTable } from "../definition/index.ts";
import {
  createClient,
  deleteFrom,
  from,
  insert as insertInto,
  update,
  type ColumnRef,
  type Expr,
  type Predicate,
} from "./index.ts";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

const everything = defineTable((c) => ({
  id: c.integer().notNull(),
  text: c.text(),
  varchar: c.varchar(20),
  smallint: c.smallint(),
  integer: c.integer(),
  bigint: c.bigint(),
  numeric: c.numeric(),
  scaled: c.numeric(12, 3),
  real: c.real(),
  doublePrecision: c.doublePrecision(),
  boolean: c.boolean(),
  uuid: c.uuid(),
  date: c.date(),
  timestamp: c.timestamp(),
  timestamptz: c.timestamptz(),
  jsonb: c.jsonb<{ tags: string[]; nested: { n: number } }>(),
  bytea: c.bytea(),
}));
const db = defineDatabase({ public: { everything } });

// Spelled out rather than derived from `everything`, so the test checks the Definition's value types.
type EverythingRow = {
  id: number;
  text: string | null;
  varchar: string | null;
  smallint: number | null;
  integer: number | null;
  bigint: bigint | null;
  numeric: string | null;
  scaled: string | null;
  real: number | null;
  doublePrecision: number | null;
  boolean: boolean | null;
  uuid: string | null;
  date: string | null;
  timestamp: Date | null;
  timestamptz: Date | null;
  jsonb: { tags: string[]; nested: { n: number } } | null;
  bytea: Uint8Array | null;
};

const columnNames = Object.keys(everything.columns);
const createTable = `create table public.everything (${Object.entries(everything.columns)
  .map(([name, col]) => `"${name}" ${col.state.sqlType}${col.state.notNull ? " not null" : ""}`)
  .join(", ")})`;

const filled = {
  id: 1,
  text: "héllo",
  varchar: "short",
  smallint: -32768,
  integer: 2147483647,
  bigint: 9007199254740993n,
  numeric: "12345678901234567890.123456789",
  scaled: "1234.500",
  real: -0,
  doublePrecision: -0,
  boolean: true,
  uuid: "123e4567-e89b-12d3-a456-426614174000",
  date: "2024-02-29",
  timestamp: new Date("2024-02-29T12:34:56.789Z"),
  timestamptz: new Date("2024-02-29T12:34:56.789Z"),
  jsonb: { tags: ["a", "b"], nested: { n: 1 } },
  bytea: new Uint8Array([0, 1, 254, 255]),
};

async function insert(row: Record<string, unknown>): Promise<void> {
  const names = columnNames.map((name) => `"${name}"`).join(", ");
  const marks = columnNames.map((_, i) => `$${i + 1}`).join(", ");
  await testDatabase.driver.query(
    `insert into public.everything (${names}) values (${marks})`,
    columnNames.map((name) => row[name] ?? null),
  );
}

beforeEach(async () => {
  await testDatabase.driver.execute(`drop table if exists public.everything; ${createTable}`);
});

describe("every column type through the postgres-js driver", () => {
  it("round-trips a filled row as the Definition's value types", async () => {
    await client.run(insertInto(db.public.everything).values(filled));

    const rows = await client.all(from(db.public.everything));

    expect(rows).toStrictEqual([filled]);
    expectTypeOf(rows).toEqualTypeOf<EverythingRow[]>();
  });

  it("reads a row of nulls", async () => {
    await insert({ id: 2 });

    const rows = await client.all(from(db.public.everything));

    expect(rows).toStrictEqual([
      { ...Object.fromEntries(columnNames.map((name) => [name, null])), id: 2 },
    ]);
  });

  it("selects every column through the callback as the Definition's value types", async () => {
    await insert(filled);
    await insert({ id: 6 });

    const rows = await client.all(
      from(db.public.everything)
        .select((e) => ({
          id: e.id,
          text: e.text,
          varchar: e.varchar,
          smallint: e.smallint,
          integer: e.integer,
          bigint: e.bigint,
          numeric: e.numeric,
          scaled: e.scaled,
          real: e.real,
          doublePrecision: e.doublePrecision,
          boolean: e.boolean,
          uuid: e.uuid,
          date: e.date,
          timestamp: e.timestamp,
          timestamptz: e.timestamptz,
          jsonb: e.jsonb,
          bytea: e.bytea,
        }))
        .where((e) => e.id.gt(0)),
    );

    const nulls = { ...Object.fromEntries(columnNames.map((name) => [name, null])), id: 6 };
    expect(rows).toStrictEqual([filled, nulls]);
    expectTypeOf(rows).toEqualTypeOf<EverythingRow[]>();
  });

  it("reads timestamps as UTC whatever the session time zone", async () => {
    const [row] = await testDatabase.driver.session(async (session) => {
      await session.execute(`
        set time zone 'Asia/Tokyo';
        insert into public.everything (id, timestamp, timestamptz, date)
        values (3, '2024-03-01 00:00:00', '2024-03-01 00:00:00+00', '2024-03-01');
      `);
      return createClient(session).all(
        from(db.public.everything).select((e) => ({
          timestamp: e.timestamp,
          timestamptz: e.timestamptz,
          date: e.date,
        })),
      );
    });

    expect(row).toStrictEqual({
      timestamp: new Date("2024-03-01T00:00:00Z"),
      timestamptz: new Date("2024-03-01T00:00:00Z"),
      date: "2024-03-01",
    });
  });

  it("writes a Date to timestamps whatever the session time zone", async () => {
    const at = new Date("2026-01-01T00:00:00Z");
    const [row] = await testDatabase.driver.session(async (session) => {
      await session.execute("set time zone 'Asia/Tokyo'");
      await session.query(
        "insert into public.everything (id, timestamp, timestamptz) values (4, $1, $2)",
        [at, at],
      );
      return createClient(session).all(
        from(db.public.everything).select((e) => ({
          timestamp: e.timestamp,
          timestamptz: e.timestamptz,
        })),
      );
    });

    expect(row).toStrictEqual({ timestamp: at, timestamptz: at });
  });

  it("filters timestamps by a Date whatever the session time zone", async () => {
    const at = new Date("2026-01-01T00:00:00Z");
    const rows = await testDatabase.driver.session(async (session) => {
      await session.execute(`
        set time zone 'Asia/Tokyo';
        insert into public.everything (id, timestamp, timestamptz)
        values (5, '2026-01-01 00:00:00', '2026-01-01 00:00:00+00');
      `);
      return createClient(session).all(
        from(db.public.everything)
          .select((e) => ({ id: e.id }))
          .where((e) => e.timestamp.eq(at))
          .where((e) => e.timestamptz.eq(at)),
      );
    });

    expect(rows).toStrictEqual([{ id: 5 }]);
  });
});

it("keeps column classes in returning callbacks", () => {
  type Document = { z: number; a: number };
  const { documents } = defineDatabase({
    public: {
      documents: defineTable((c) => ({ id: c.integer().primaryKey(), value: c.json<Document>() })),
    },
  }).public;
  const fields = (r: {
    id: ColumnRef<number, "number">;
    value: ColumnRef<Document | null, "json">;
  }) => ({ matched: r.id.eq(1), value: r.value });

  const added = insertInto(documents).values({ id: 1, value: { z: 1, a: 2 } });
  expect(added.returning(fields).toSql()).toStrictEqual({
    text: 'insert into "public"."documents" ("id", "value") values ($1, $2::text::json) returning "id" = $3 as "matched", "value"',
    params: [1, '{"z":1,"a":2}', 1],
  });
  expect(
    added
      .onConflict((r) => [r.id])
      .doNothing()
      .returning(fields)
      .toSql().text,
  ).toContain('do nothing returning "id" = $3 as "matched", "value"');
  expect(update(documents).set({ value: null }).allRows().returning(fields).toSql().text).toContain(
    'returning "id" = $2 as "matched", "value"',
  );
  expect(deleteFrom(documents).allRows().returning(fields).toSql().text).toContain(
    'returning "id" = $1 as "matched", "value"',
  );
});

it("casts the array literal for a domain over json through the base array type", () => {
  const payload = defineDomain((c) => c.json<boolean | number[]>());
  const { documents } = defineDatabase({
    public: { payload, documents: defineTable((c) => ({ values: c.domain(payload).array() })) },
  }).public;

  expect(
    insertInto(documents)
      .values({ values: [false, null, [1, 2]] })
      .toSql(),
  ).toStrictEqual({
    text: 'insert into "public"."documents" ("values") values ($1::text::json[])',
    params: ['{"false",NULL,"[1,2]"}'],
  });
});

it("checks jsonb object literals and still accepts generic comparison values", () => {
  type Document = { name: string; age?: number };
  expectTypeOf((jsonb: ColumnRef<Document, "jsonb">, json: ColumnRef<Document, "json">) => {
    // @ts-expect-error -- The optional field is age.
    jsonb.eq({ name: "a", agee: 3 });
    // @ts-expect-error -- The ref's name also fits Document, but json has no equality operator.
    jsonb.eq(json);
    return jsonb.eq({ name: "a", age: 3 });
  }).returns.toExtend<Predicate>();
  expectTypeOf((jsonb: ColumnRef<Partial<Document>, "jsonb">) => {
    // @ts-expect-error -- An all-optional document still has known keys.
    return jsonb.eq({ name: "a", agee: 3 });
  }).returns.toExtend<Predicate>();
  expectTypeOf(<V>(ref: ColumnRef<V, "text">, value: NonNullable<V>) =>
    ref.eq(value),
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
  expectTypeOf(<V>(ref: ColumnRef<V>, value: NonNullable<V>) =>
    ref.eq(value),
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
  expectTypeOf(<V, S extends "number" | "text">(ref: ColumnRef<V, S>, value: NonNullable<V>) =>
    ref.eq(value),
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
});

it("refuses a json column as an operand of an untyped jsonb comparison", () => {
  expectTypeOf((json: ColumnRef<unknown, "json">, jsonb: ColumnRef<unknown, "jsonb">) => {
    // @ts-expect-error -- Postgres has no comparison operator between json and jsonb.
    return jsonb.eq(json);
  }).returns.toEqualTypeOf<Expr<boolean | null>>();
  expectTypeOf((jsonb: ColumnRef<unknown, "jsonb">) =>
    jsonb.eq({ "~class": "json" } as const),
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
  expectTypeOf((jsonb: ColumnRef<object, "jsonb">) =>
    jsonb.eq({ name: "a" }),
  ).returns.toExtend<Predicate>();
});
