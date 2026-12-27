import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defineDatabase, defineDomain, defineTable } from "../definition/index.ts";
import { createClient, from, insert, sql, update } from "./index.ts";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

const domains = {
  domjsonb: defineDomain((c) => c.jsonb()),
};
const t = defineTable((c) => ({
  id: c.integer().primaryKey(),
  b: c.domain(domains.domjsonb),
}));
const db = defineDatabase({ public: { ...domains, t } });

const setup = [
  "drop table if exists public.t",
  "drop domain if exists public.domjsonb",
  "create domain public.domjsonb as jsonb",
  "create table public.t (id integer primary key, b public.domjsonb)",
].join("; ");

// postgres.js v4 loads the database's domains when a query first meets a type it doesn't know, and
// writes a param of a domain it loaded differently from one of a domain created later.
const loadedBefore = createClient(testDatabase.ownPool({ max: 1 }));

beforeAll(async () => {
  await testDatabase.driver.execute(
    "create type public.met as enum ('a'); create table public.meets (m public.met)",
  );
  await loadedBefore.run(sql`insert into public.meets values (${"a"})`);
  // Created once: the connection has not met these types, and postgres.js caches prepared statements.
  await testDatabase.driver.execute(setup);
});

beforeEach(async () => {
  await testDatabase.driver.execute("truncate public.t");
});

/** Raw SQL, so a test of an update fails on the update rather than on the row it needs. */
const seedRow = () =>
  testDatabase.driver.execute(`insert into public.t (id, b) values (1, '{"old": true}')`);

const values: [string, unknown][] = [
  ["an object", { a: 1, nested: [true, null, "x"] }],
  ["an array", [1, "two", null]],
  ["a string", "text"],
  ["a number", 42],
];
const upsertValues: [string, unknown][] = [...values, ["a boolean", false]];

describe("domains over jsonb", () => {
  it.each(values)("round-trips %s through insert and a select", async (_name, value) => {
    await client.run(insert(db.public.t).values({ id: 1, b: value }));

    const rows = await client.all(from(db.public.t));

    expect(rows).toStrictEqual([{ id: 1, b: value }]);
  });

  it.each(values)(
    "round-trips %s on a connection that loaded its types before the domain existed",
    async (_name, value) => {
      await loadedBefore.run(insert(db.public.t).values({ id: 1, b: value }));

      expect(await loadedBefore.all(from(db.public.t))).toStrictEqual([{ id: 1, b: value }]);
    },
  );

  it("binds the value as JSON text, which Postgres casts", () => {
    expect(insert(db.public.t).values({ id: 1, b: "text" }).toSql()).toStrictEqual({
      text: 'insert into "public"."t" ("id", "b") values ($1, $2::text::jsonb)',
      params: [1, '"text"'],
    });
  });

  it("inserts several rows at once, and a NULL", async () => {
    await client.run(
      insert(db.public.t).valuesMany([
        { id: 1, b: { a: 1 } },
        { id: 2, b: "two" },
        { id: 3, b: null },
      ]),
    );

    const rows = await client.all(from(db.public.t));

    expect(rows).toStrictEqual([
      { id: 1, b: { a: 1 } },
      { id: 2, b: "two" },
      { id: 3, b: null },
    ]);
  });

  it("matches a jsonb domain column with eq", async () => {
    await client.run(
      insert(db.public.t).valuesMany([
        { id: 1, b: { a: 1 } },
        { id: 2, b: { a: 2 } },
      ]),
    );

    const rows = await client.all(
      from(db.public.t)
        .select((r) => ({ id: r.id }))
        .where((r) => r.b.eq({ a: 2 })),
    );

    expect(rows).toStrictEqual([{ id: 2 }]);
  });

  it("returns the inserted value from returning", async () => {
    const rows = await client.all(
      insert(db.public.t)
        .values({ id: 1, b: { a: 1 } })
        .returning((r) => ({ b: r.b })),
    );

    expect(rows).toStrictEqual([{ b: { a: 1 } }]);
  });

  it.each(values)("writes %s through update's set", async (_name, value) => {
    await seedRow();

    await client.run(
      update(db.public.t)
        .set({ b: value })
        .where((r) => r.id.eq(1)),
    );

    expect(await client.all(from(db.public.t))).toStrictEqual([{ id: 1, b: value }]);
  });

  it.each(upsertValues)("writes %s through upsert's doUpdate", async (_name, value) => {
    await seedRow();

    // The inserted row leaves `b` out, so only doUpdate's assignment carries the value.
    await client.run(
      insert(db.public.t)
        .values({ id: 1 })
        .onConflict((r) => [r.id])
        .doUpdate(() => ({ b: value })),
    );

    expect(await client.all(from(db.public.t))).toStrictEqual([{ id: 1, b: value }]);
  });

  it("sets NULL through update's set, not a JSON null", async () => {
    await seedRow();

    await client.run(
      update(db.public.t)
        .set({ b: null })
        .where((r) => r.id.eq(1)),
    );

    const rows = await client.all(
      from(db.public.t)
        .pick("id")
        .where((r) => r.b.isNull()),
    );
    expect(rows).toStrictEqual([{ id: 1 }]);
  });
});
