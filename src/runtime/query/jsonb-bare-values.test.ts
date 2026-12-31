import * as fc from "fast-check";
import { beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { createClient } from "./client.ts";
import { from } from "./from.ts";
import { insert } from "./insert.ts";
import type { ColumnRef, Expr } from "./index.ts";
import { sql } from "./sql.ts";
import { update } from "./update.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

const db = defineDatabase({
  public: {
    flags: defineTable((c) => ({
      id: c.integer().primaryKey(),
      j: c.jsonb(),
      js: c.jsonb().array(),
    })),
  },
});
const flags = db.public.flags;

beforeEach(async () => {
  await testDatabase.driver.execute(
    "drop table if exists public.flags; create table public.flags (id integer primary key, j jsonb, js jsonb[])",
  );
});

it("round-trips a bare true in a jsonb column through insert", async () => {
  await client.run(insert(flags).values({ id: 1, j: true }));

  expect(await client.all(from(flags))).toStrictEqual([{ id: 1, j: true, js: null }]);
});

it("writes a bare true in a jsonb column through update", async () => {
  await client.run(insert(flags).values({ id: 1, j: { a: 1 } }));

  await client.run(update(flags).set({ j: true }).allRows());

  expect(await client.all(from(flags))).toMatchObject([{ j: true }]);
});

it("refuses an expression as a JSONB value before an update can match an empty object", async () => {
  await client.run(
    insert(flags).valuesMany([
      { id: 1, j: "alpha" },
      { id: 7, j: {} },
    ]),
  );
  const rhs = sql.expr`to_jsonb(${"alpha"}::text)`;
  const change = update(flags).set({ js: [true] });
  const control = change
    .where((r) => sql.expr<boolean>`${r.j} = ${rhs}`)
    .returning((r) => ({ id: r.id }));
  expect(await client.all(control)).toStrictEqual([{ id: 1 }]);

  const value: object = rhs;
  const unsafe = change.where((r) => r.j.eq(value)).returning((r) => ({ id: r.id }));
  await expect(client.all(unsafe)).rejects.toMatchObject({
    message: 'Can\'t write column "j" of "public"."flags" as JSON',
    cause: { message: "Use sql.expr to compare a JSONB value with a SQL expression or column" },
  });
  expect(await client.one(from(flags).where((r) => r.id.eq(7)))).toStrictEqual({
    id: 7,
    j: {},
    js: null,
  });
});

it("checks visible query operands inside JSONB values", () => {
  expectTypeOf(
    (
      doc: ColumnRef<unknown, "jsonb">,
      list: ColumnRef<unknown[], "jsonb[]">,
      title: ColumnRef<string, "text">,
      expression: Expr,
    ) => {
      // @ts-expect-error -- A list binds each item as data.
      void doc.in([title]);
      // @ts-expect-error -- A compatible ref is only valid as a direct comparison operand.
      void doc.notIn([doc]);
      // @ts-expect-error -- A document field would bind the ref's name.
      void doc.eq({ key: title });
      // @ts-expect-error -- A JSON array cannot hold a ref.
      void doc.eq([title]);
      // @ts-expect-error -- A comparison cannot render an expression as its value.
      void doc.eq(expression);
      // @ts-expect-error -- An expression inside a nested document is still an expression.
      void doc.lt({ outer: [{ key: expression }] });
      // @ts-expect-error -- An array element must be a value.
      void list.includes(doc);
      // @ts-expect-error -- Each whole-array element must also be a value.
      void list.ne([expression]);
      return doc.eq({ name: "title" });
    },
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
  expectTypeOf(
    (
      doc: ColumnRef<unknown, "jsonb">,
      other: ColumnRef<string, "jsonb"> | ColumnRef<number, "jsonb">,
    ) => doc.eq(other),
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
  expectTypeOf(
    (
      doc: ColumnRef<object, "jsonb">,
      other: ColumnRef<string, "jsonb"> | ColumnRef<number, "jsonb">,
    ) => doc.eq(other),
  ).returns.toEqualTypeOf<Expr<boolean>>();
});

const widen = (value: object): object => value;
const invalid = (column: string) => `column "${column}" of "public"."flags"`;

it("rejects refs and expressions hidden in JSONB predicate values when rendering", () => {
  const query = from(flags);
  const expression: object = sql.expr`1`;
  expect(() => query.where((r) => r.j.in([widen(r.id)])).toSql()).toThrow(invalid("j"));
  expect(() => query.where((r) => r.j.notIn([{ key: [expression] }])).toSql()).toThrow(
    invalid("j"),
  );
  expect(() => query.where((r) => r.j.eq({ key: widen(r.id) })).toSql()).toThrow(invalid("j"));
  expect(() => query.where((r) => r.j.eq([widen(r.id)])).toSql()).toThrow(invalid("j"));
  expect(() => query.where((r) => r.j.eq(expression)).toSql()).toThrow(invalid("j"));
  expect(() => query.where((r) => r.js.includes(widen(r.j))).toSql()).toThrow(invalid("js"));
  expect(() => query.where((r) => r.js.ne([expression])).toSql()).toThrow(invalid("js"));
});

it("checks the JSON a predicate binds without changing assignment values", () => {
  const value = { toJSON: () => ({ nested: sql.expr`1` }) };
  expect(() =>
    from(flags)
      .where((r) => r.j.eq(value))
      .toSql(),
  ).toThrow('"j"');
  expect(
    update(flags)
      .set({ j: value, js: [value] })
      .allRows()
      .toSql().params,
  ).toStrictEqual(['{"nested":{}}', String.raw`{"{\"nested\":{}}"}`]);
});

it("matches literal JSONB documents and compatible refs by value", async () => {
  const name = { name: "id" };
  await client.run(
    insert(flags).valuesMany([
      { id: 1, j: name, js: [[name]] },
      { id: 2, j: [name], js: [name] },
    ]),
  );
  const query = from(flags).pick("id");
  expect(await client.all(query.where((r) => r.j.in([name])))).toStrictEqual([{ id: 1 }]);
  expect(await client.all(query.where((r) => r.j.eq([name])))).toStrictEqual([{ id: 2 }]);
  expect(await client.all(query.where((r) => r.js.includes(name)))).toStrictEqual([{ id: 2 }]);
  const joined = from(flags)
    .innerJoin(flags, (a, b) => a.j.eq(b.j))
    .where((a) => a.j.eq(name))
    .select((_a, b) => ({ id: b.id }));
  expect(await client.all(joined)).toStrictEqual([{ id: 1 }]);
});

describe.each([true, false])("a bare %s in a jsonb column", (value) => {
  it("is written by an upsert's doUpdate", async () => {
    await client.run(insert(flags).values({ id: 1, j: { a: 1 } }));

    await client.run(
      insert(flags)
        .values({ id: 1, j: value })
        .onConflict((r) => [r.id])
        .doUpdate(() => ({ j: value })),
    );

    expect(await client.all(from(flags))).toMatchObject([{ j: value }]);
  });

  it("is matched by eq", async () => {
    await client.run(insert(flags).values({ id: 1, j: value }));
    await client.run(insert(flags).values({ id: 2, j: !value }));

    const rows = await client.all(from(flags).where((r) => r.j.eq(value)));

    expect(rows.map((row) => row.id)).toStrictEqual([1]);
  });
});

describe.each([true, false])("a bare %s in a jsonb list", (value) => {
  it("is matched by in and left out by notIn", async () => {
    await client.run(insert(flags).values({ id: 1, j: value }));
    await client.run(insert(flags).values({ id: 2, j: !value }));

    const matched = await client.all(from(flags).where((r) => r.j.in([value])));
    const left = await client.all(from(flags).where((r) => r.j.notIn([value])));

    expect(matched.map((row) => row.id)).toStrictEqual([1]);
    expect(left.map((row) => row.id)).toStrictEqual([2]);
  });

  it("is found by includes in a jsonb array column", async () => {
    await client.run(insert(flags).values({ id: 1, js: [value] }));
    await client.run(insert(flags).values({ id: 2, js: [!value] }));

    const rows = await client.all(from(flags).where((r) => r.js.includes(value)));

    expect(rows.map((row) => row.id)).toStrictEqual([1]);
  });
});

describe("a null in a jsonb column", () => {
  it("is written as a SQL NULL, not a JSON null", async () => {
    await client.run(insert(flags).values({ id: 1, j: null }));

    const rows = await client.all(from(flags).where((r) => r.j.isNull()));

    expect(rows).toStrictEqual([{ id: 1, j: null, js: null }]);
  });
});

describe("a value with no JSON form in a jsonb column", () => {
  it.each([
    ["function", () => 1],
    ["symbol", Symbol("s")],
  ])("fails on a %s", async (_, value) => {
    await expect(client.run(insert(flags).values({ id: 1, j: value }))).rejects.toMatchObject({
      message: 'Can\'t write column "j" of "public"."flags" as JSON',
    });
  });
});

describe("a bare bigint in a jsonb column", () => {
  it("fails naming the column, with the serializer's error as the cause", async () => {
    await expect(client.run(insert(flags).values({ id: 1, j: 5n }))).rejects.toMatchObject({
      message: 'Can\'t write column "j" of "public"."flags" as JSON',
      cause: expect.any(TypeError) as unknown,
    });
  });
});

// Postgres rejects a NUL in jsonb text.
const json = fc
  .jsonValue({ depthSize: "medium" })
  .filter((value) => !JSON.stringify(value).includes("\\u0000"))
  .map((value): unknown => JSON.parse(JSON.stringify(value)));

describe("any JSON value in a jsonb column", () => {
  it("reads back through the builder as written, booleans included", async () => {
    await fc.assert(
      fc.property(json, async (written) => {
        await client.run(insert(flags).values({ id: 1, j: written }));
        const rows = await client.all(from(flags));
        await testDatabase.driver.execute("delete from public.flags");
        expect(rows[0]?.j).toStrictEqual(written);
      }),
      { numRuns: 100 },
    );
  });
});
