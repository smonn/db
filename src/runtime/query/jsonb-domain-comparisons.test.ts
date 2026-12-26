import { beforeAll, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineDomain, defineTable } from "../definition/index.ts";
import { createClient, from, sql } from "./index.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.ownPool({ max: 1 }));
const loadedBefore = createClient(testDatabase.ownPool({ max: 1 }));

const doc = defineDomain((c) => c.jsonb());
const db = defineDatabase({
  public: {
    doc,
    docs: defineTable((c) => ({
      id: c.integer().primaryKey(),
      d: c.domain(doc),
      ds: c.domain(doc).array(),
    })),
  },
});

beforeAll(async () => {
  await testDatabase.driver.execute(
    "create type public.met as enum ('a'); create table public.meets (m public.met)",
  );
  await loadedBefore.run(sql`insert into public.meets values (${"a"})`);
  await testDatabase.driver.execute(`
    create domain public.doc as jsonb;
    create table public.docs (id integer primary key, d public.doc, ds public.doc[]);
    insert into public.docs values
      (1, 'false', array['false'::public.doc]),
      (2, 'true', array['true'::public.doc]),
      (3, null, array[null::public.doc]),
      (4, '"42"', array['"42"'::public.doc]),
      (5, '42', array['42'::public.doc]),
      (6, '{"a":1}', array['{"a":1}'::public.doc]),
      (7, '[1,2]', array['[1,2]'::public.doc])
  `);
});

const docs = from(db.public.docs)
  .pick("id")
  .orderBy((r) => r.id);

describe.each([
  ["a new connection", client],
  ["a connection that loaded its types before the domain existed", loadedBefore],
] as const)("on %s", (_name, connection) => {
  it.each([
    ["eq", [1], [2]],
    ["ne", [2], [1]],
    ["gt", [2], []],
    ["gte", [1, 2], [2]],
    ["lt", [], [1]],
    ["lte", [1], [1, 2]],
  ] as const)("compares booleans with %s", async (operator, falseIds, trueIds) => {
    const booleans = docs.where((r) => r.id.lte(3));
    const falses = await connection.all(booleans.where((r) => r.d[operator](false)));
    const trues = await connection.all(booleans.where((r) => r.d[operator](true)));

    expect(falses.map((row) => row.id)).toStrictEqual(falseIds);
    expect(trues.map((row) => row.id)).toStrictEqual(trueIds);
  });

  it.each([
    [false, 1],
    [true, 2],
  ])("finds %s with includes", async (value, id) => {
    expect(await connection.all(docs.where((r) => r.ds.includes(value)))).toStrictEqual([{ id }]);
  });

  it.each([
    ["a string", "42", 4],
    ["a number", 42, 5],
    ["an object", { a: 1 }, 6],
    ["an array", [1, 2], 7],
  ] as const)("matches %s with eq and includes", async (_kind, value, id) => {
    expect(await connection.all(docs.where((r) => r.d.eq(value)))).toStrictEqual([{ id }]);
    expect(await connection.all(docs.where((r) => r.ds.includes(value)))).toStrictEqual([{ id }]);
  });
});

it.each([
  // @ts-expect-error -- undefined is outside the typed comparison API.
  ["eq", () => docs.where((r) => r.d.eq(undefined))],
  // @ts-expect-error -- undefined is outside the typed comparison API.
  ["includes", () => docs.where((r) => r.ds.includes(undefined))],
] as const)("leaves undefined to the driver for %s", async (_operator, query) => {
  await expect(client.all(query())).rejects.toMatchObject({ code: "UNDEFINED_VALUE" });
});

it.each([
  ["d", () => docs.where((r) => r.d.eq(5n))],
  ["ds", () => docs.where((r) => r.ds.includes(5n))],
] as const)("names column %s when comparing a bigint", async (column, query) => {
  await expect(client.all(query())).rejects.toMatchObject({
    message: `Can't write column "${column}" of "public"."docs" as JSON`,
    cause: expect.any(TypeError) as unknown,
  });
});
