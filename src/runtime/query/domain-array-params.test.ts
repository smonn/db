import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineDomain, defineTable } from "../definition/index.ts";
import { createClient, from, insert, update } from "./index.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

const types = {
  jsonDoc: defineDomain((c) => c.jsonb(), { checks: { small: "jsonb_typeof(value) <> 'number'" } }),
  rawBytes: defineDomain((c) => c.bytea(), { checks: { small: "octet_length(value) < 4" } }),
  yesNo: defineDomain((c) => c.boolean(), { checks: { yes: "value" } }),
  shortText: defineDomain((c) => c.text()),
};
const items = defineTable((c) => ({
  id: c.integer().notNull(),
  doc: c.domain(types.jsonDoc),
  docs: c.domain(types.jsonDoc).array(),
  blobs: c.domain(types.rawBytes).array(),
  flags: c.domain(types.yesNo).array(),
  words: c.domain(types.shortText).array(),
}));
const db = defineDatabase({ typeLib: types, public: { items } }, { casing: "snake_case" });

const bytes = (...values: number[]) => new Uint8Array(values);

beforeAll(async () => {
  await testDatabase.driver.execute(`
    create schema type_lib;
    create domain type_lib.json_doc as jsonb constraint small check (jsonb_typeof(value) <> 'number');
    create domain type_lib.raw_bytes as bytea constraint small check (octet_length(value) < 4);
    create domain type_lib.yes_no as boolean constraint yes check (value);
    create domain type_lib.short_text as text;
    create table public.items (
      id integer not null,
      doc type_lib.json_doc,
      docs type_lib.json_doc[] unique,
      blobs type_lib.raw_bytes[] unique,
      flags type_lib.yes_no[] unique,
      words type_lib.short_text[] unique
    );
  `);
});

beforeEach(async () => {
  await testDatabase.driver.execute("truncate public.items");
});

const comparisons = [
  ["jsonb", "docs", "json_doc", from(db.public.items).where((r) => r.docs.eq([{ a: 1 }, null]))],
  ["bytea", "blobs", "raw_bytes", from(db.public.items).where((r) => r.blobs.eq([bytes(1)]))],
  ["boolean", "flags", "yes_no", from(db.public.items).where((r) => r.flags.eq([true, null]))],
] as const;

describe("a comparison with a domain array", () => {
  it.each(comparisons)(
    "casts a %s domain's param to the column's own type and leaves the column bare",
    (_base, column, domain, query) => {
      expect(query.toSql().text).toContain(
        ` where "${column}" = $1::text::"type_lib"."${domain}"[]`,
      );
    },
  );

  it.each(comparisons)(
    "can use an index on a %s domain array",
    async (_base, column, _d, query) => {
      const { text, params } = query.toSql();

      const plan = await testDatabase.driver.session(async (session) => {
        await session.execute("set enable_seqscan = off");
        return session.query(`explain ${text}`, params);
      });

      expect(JSON.stringify(plan.rows)).toContain(`items_${column}_key`);
    },
  );

  it("matches the row that holds the value", async () => {
    const row = { docs: [{ a: 1 }, null], blobs: [bytes(1, 2)], flags: [true, null] };
    await client.run(insert(db.public.items).valuesMany([{ id: 1, ...row }, { id: 2 }]));

    const rows = await client.all(
      from(db.public.items)
        .pick("id")
        .where((r) => r.docs.eq(row.docs))
        .where((r) => r.blobs.eq(row.blobs))
        .where((r) => r.flags.eq(row.flags)),
    );

    expect(rows).toStrictEqual([{ id: 1 }]);
  });

  it.each([
    ["jsonb", from(db.public.items).where((r) => r.docs.eq([1]))],
    ["bytea", from(db.public.items).where((r) => r.blobs.eq([bytes(1, 2, 3, 4)]))],
    ["boolean", from(db.public.items).where((r) => r.flags.eq([false]))],
  ] as const)("rejects a value the %s domain's CHECK refuses", async (_base, query) => {
    await expect(client.all(query)).rejects.toMatchObject({ code: "23514" });
  });

  it("leaves the param of a domain over any other type uncast", () => {
    const query = from(db.public.items).where((r) => r.words.eq(["a"]));

    expect(query.toSql().text).toContain(' where "words" = $1');
    expect(query.toSql().text).not.toContain("$1::");
  });

  it("names the column when its domain isn't in the Database", () => {
    const partial = defineDatabase({ public: { items } });

    expect(() =>
      from(partial.public.items)
        .where((r) => r.docs.eq([]))
        .toSql(),
    ).toThrow(
      `Can't compare column "docs" of "public"."items": its domain is not in the Database; roll it up beside the tables in a schema`,
    );
  });
});

const written = {
  doc: { a: 1 },
  docs: [{ a: 1 }, null],
  blobs: [bytes(1), null],
  flags: [true, null],
  words: ["a", null],
};
const nulls = { doc: null, docs: null, blobs: null, flags: null, words: null };

describe("a value written to a domain column", () => {
  it("goes out as text, which Postgres casts to the base type", () => {
    expect(
      insert(db.public.items)
        .values({ id: 1, ...written })
        .toSql(),
    ).toStrictEqual({
      text: 'insert into "public"."items" ("id", "doc", "docs", "blobs", "flags", "words") values ($1, $2::text::jsonb, $3::text::jsonb[], $4::text::bytea[], $5::text::boolean[], $6)',
      params: [
        1,
        '{"a":1}',
        '{"{\\"a\\":1}",NULL}',
        '{"\\\\x01",NULL}',
        '{"t",NULL}',
        '{"a",NULL}',
      ],
    });
  });

  it("casts only a scalar jsonb value in a column of the base type itself", () => {
    const plain = defineTable((c) => ({ doc: c.jsonb(), docs: c.jsonb().array() }));
    const { public: tables } = defineDatabase({ public: { plain } });

    expect(
      insert(tables.plain)
        .values({ doc: { a: 1 }, docs: [{ a: 1 }] })
        .toSql().text,
    ).toBe('insert into "public"."plain" ("doc", "docs") values ($1::text::jsonb, $2)');
  });

  it("has the same SQL text for a NULL, which stays a SQL NULL", async () => {
    const withNulls = insert(db.public.items).values({ id: 1, ...nulls });

    expect(withNulls.toSql()).toStrictEqual({
      text: insert(db.public.items)
        .values({ id: 1, ...written })
        .toSql().text,
      params: [1, null, null, null, null, null],
    });

    await client.run(withNulls);
    const { rows } = await testDatabase.driver.query(
      "select num_nulls(doc, docs, blobs, flags, words) as n from public.items",
    );
    expect(rows).toStrictEqual([{ n: 5 }]);
  });

  it("has the same SQL text for a NULL in update's set", () => {
    const text = (row: typeof written | typeof nulls) =>
      update(db.public.items)
        .set(row)
        .where((r) => r.id.eq(1))
        .toSql().text;

    expect(text(nulls)).toBe(text(written));
  });
});
