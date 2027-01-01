import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { createClient } from "./client.ts";
import { deleteFrom } from "./delete.ts";
import type { Predicate } from "./refs.ts";
import { from } from "./from.ts";
import { insert } from "./insert.ts";
import { sql } from "./sql.ts";
import { update } from "./update.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

type Named = { name: string };
const encode = vi.fn<(value: Named) => string>((value) => value.name);
const named = { encode, decode: (name: string): Named => ({ name }) };
const lines = {
  encode: (value: Named[]) => value.map(({ name }) => name).join("\n"),
  decode: (text: string): Named[] => text.split("\n").map((name) => ({ name })),
};

const { things } = defineDatabase({
  public: {
    things: defineTable((c) => ({
      id: c.integer().primaryKey(),
      title: c.text(),
      label: c.text().codec(named),
      tags: c.text().codec(named).array(),
      words: c.text().array(),
      lines: c.text().codec(lines),
    })),
  },
}).public;

const row = (id: number, title: string, name: string) => ({
  id,
  title,
  label: { name },
  tags: [{ name }],
  words: [name],
  lines: [{ name }],
});
// The second row holds the key "title", which a ref to `title` encodes as.
const rows = [row(1, "alpha", "alpha"), row(2, "beta", "title")];

beforeEach(async () => {
  await testDatabase.driver.execute(
    "drop table if exists public.things; create table public.things (id integer primary key, title text, label text, tags text[], words text[], lines text)",
  );
  await client.run(insert(things).valuesMany(rows));
  encode.mockClear();
});

const query = from(things);
type Row = Parameters<Parameters<typeof query.where>[0]>[0];
type Build = (r: Row) => Predicate;

/** Calls a ref's method with a value its type refuses, as a cast would. */
function widened(ref: object, method: string, value: unknown): Predicate {
  const called: unknown = Reflect.get(ref, method);
  if (typeof called !== "function") throw new TypeError(`No method ${method}`);
  const predicate: unknown = Reflect.apply(called, ref, [value]);
  return sql.expr<boolean>`${predicate}`;
}

const expression = sql.expr<string>`'alpha'`;
const misuses: readonly (readonly [name: string, column: string, build: Build])[] = [
  ["in with a ref", "label", (r) => widened(r.label, "in", [r.title])],
  ["notIn with a ref", "label", (r) => widened(r.label, "notIn", [{ name: "a" }, r.title])],
  ["eq with an expression", "label", (r) => widened(r.label, "eq", expression)],
  ["includes with a ref", "tags", (r) => widened(r.tags, "includes", r.title)],
  ["eq with an array of a ref", "tags", (r) => widened(r.tags, "eq", [r.title])],
  ["ne with an array of a ref", "tags", (r) => widened(r.tags, "ne", [null, r.title])],
  ["eq with an array a codec joins", "lines", (r) => widened(r.lines, "eq", [r.title])],
  ["in with a ref and no codec", "title", (r) => widened(r.title, "in", [r.title])],
  ["notIn with a ref and no codec", "title", (r) => widened(r.title, "notIn", [r.title])],
  ["in with a ref in place of a list", "title", (r) => widened(r.title, "in", r.words)],
  ["ne with an expression and no codec", "title", (r) => widened(r.title, "ne", expression)],
  ["gte with an expression and no codec", "title", (r) => widened(r.title, "gte", expression)],
  ["includes with a ref and no codec", "words", (r) => widened(r.words, "includes", r.title)],
  ["ne with an array and no codec", "words", (r) => widened(r.words, "ne", [expression])],
  ["like with a ref", "title", (r) => widened(r.title, "like", r.title)],
  ["like with an expression", "label", (r) => widened(r.label, "like", expression)],
  ["ilike with a ref", "label", (r) => widened(r.label, "ilike", r.title)],
  ["ilike with an expression", "title", (r) => widened(r.title, "ilike", expression)],
];

describe.each(misuses)("%s", (_, column, build) => {
  const refusal = new TypeError(
    `Can't compare column "${column}" of "public"."things" with a column or SQL expression as a value; compare a column directly, or use sql.expr`,
  );

  it("fails before an update or delete encodes it or changes a row", async () => {
    const change = update(things).set({ title: "changed" }).where(build);
    await expect(client.run(change)).rejects.toThrow(refusal);
    await expect(client.run(deleteFrom(things).where(build))).rejects.toThrow(refusal);

    expect(encode).not.toHaveBeenCalled();
    expect(await client.all(query.orderBy((r) => r.id))).toStrictEqual(rows);
  });
});

const ids = (build: Parameters<typeof query.where>[0]) => client.all(query.pick("id").where(build));

it("matches the same rows by a direct column comparison, sql.expr, and a literal", async () => {
  expect(await ids((r) => r.label.eq(r.title))).toStrictEqual([{ id: 1 }]);
  expect(await ids((r) => sql.expr<boolean>`${r.label} = ${r.title}`)).toStrictEqual([{ id: 1 }]);
  expect(await ids((r) => sql.expr<boolean>`${r.title} = ${expression}`)).toStrictEqual([
    { id: 1 },
  ]);
  expect(await ids((r) => r.label.in([{ name: "alpha" }]))).toStrictEqual([{ id: 1 }]);
  expect(await ids((r) => r.tags.ne([{ name: "title" }]))).toStrictEqual([{ id: 1 }]);
  expect(await ids((r) => r.tags.eq(r.words))).toStrictEqual([{ id: 1 }, { id: 2 }]);
  expect(await ids((r) => r.lines.eq([{ name: "alpha" }]))).toStrictEqual([{ id: 1 }]);
  expect(await ids((r) => r.title.ilike("ALPH%"))).toStrictEqual([{ id: 1 }]);
});

it("hands a codec an object that holds an expression, or an array that holds itself", () => {
  const { custom } = defineDatabase({
    public: {
      custom: defineTable((c) => ({
        value: c.text().codec({ encode: () => "encoded", decode: (): unknown => null }),
      })),
    },
  }).public;
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const value of [{ note: expression }, cycle]) {
    const { params } = from(custom)
      .where((r) => r.value.eq(value))
      .toSql();
    expect(params).toStrictEqual(["encoded"]);
  }
});

it("leaves an assignment to write what its codec returns", () => {
  const value: Named = Object.assign({ name: "a" }, { note: expression });
  const { params } = update(things).set({ label: value }).allRows().toSql();
  expect(params).toStrictEqual(["a"]);
});
