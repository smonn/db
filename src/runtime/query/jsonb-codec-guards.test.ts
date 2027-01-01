import { beforeEach, expect, it, vi } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { createClient } from "./client.ts";
import { from } from "./from.ts";
import { insert } from "./insert.ts";
import { sql } from "./sql.ts";
import { update } from "./update.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

const decode = (): object => ({});
const copying = { encode: (v: object) => ({ ...v }), decode };
const flattening = {
  encode: (v: object): unknown => JSON.parse(JSON.stringify(v)),
  decode,
};
const { docs } = defineDatabase({
  public: {
    docs: defineTable((c) => ({
      id: c.integer().primaryKey(),
      copied: c.jsonb().codec(copying),
      flat: c.jsonb().codec(flattening),
      list: c.jsonb().codec(copying).array(),
      plain: c.jsonb(),
      label: c
        .text()
        .codec({ encode: (v: { name: string }) => v.name, decode: (name) => ({ name }) }),
    })),
  },
}).public;

beforeEach(async () => {
  await testDatabase.driver.execute(
    "drop table if exists public.docs; create table public.docs (id integer primary key, copied jsonb, flat jsonb, list jsonb[], plain jsonb, label text)",
  );
});

const widen = (value: object): object => value;
const query = from(docs);
type Build = Parameters<typeof query.where>[0];
const rendering = (build: Build) => () => query.where(build).toSql();
const refused = (column: string) =>
  new Error(`Can't write column "${column}" of "public"."docs" as JSON`, {
    cause: new TypeError("Use sql.expr to compare a JSONB value with a SQL expression or column"),
  });
type Hold = (ref: object) => object;
const flat = (hold: Hold) => rendering((r) => r.flat.eq(hold(r.id)));
const getter: Hold = (ref) => ({
  get k() {
    return ref;
  },
});
const copied = (hold: Hold) => rendering((r) => r.copied.eq(hold(r.id)));

it("refuses a ref before a copying codec can turn it into a matching document", async () => {
  await client.run(
    insert(docs).valuesMany([
      { id: 1, copied: { k: "alpha" } },
      { id: 2, copied: { name: "id" } },
    ]),
  );
  const change = update(docs)
    .set({ flat: { changed: true } })
    .where((r) => r.copied.in([widen(r.id)]))
    .returning((r) => ({ id: r.id }));
  await expect(client.all(change)).rejects.toThrow(refused("copied"));
});

it("checks each operand a codec could flatten", () => {
  const expression = widen(sql.expr`1`);
  expect.soft(rendering((r) => r.copied.eq(expression))).toThrow(refused("copied"));
  expect.soft(rendering((r) => r.copied.notIn([{}, widen(r.id)]))).toThrow(refused("copied"));
  expect.soft(rendering((r) => r.flat.eq({ k: [widen(r.id)] }))).toThrow(refused("flat"));
  expect.soft(rendering((r) => r.list.eq([{}, widen(r.id)]))).toThrow(refused("list"));
  expect.soft(rendering((r) => r.list.includes(widen(r.id)))).toThrow(refused("list"));
});

it("finds a ref in any data a codec could read", () => {
  class Filter {
    readonly field: object;
    constructor(field: object) {
      this.field = field;
    }
  }
  expect.soft(flat((ref) => new Filter(ref))).toThrow(refused("flat"));
  expect.soft(flat((ref) => new Map([["k", ref]]))).toThrow(refused("flat"));
  expect.soft(flat((ref) => new Set([ref]))).toThrow(refused("flat"));
  expect.soft(flat((ref) => ({ none: null, missing: undefined, ref }))).toThrow(refused("flat"));
});

it("checks what a codec returns when only a getter or toJSON yields the ref", () => {
  expect.soft(copied(getter)).toThrow(refused("copied"));
  expect.soft(copied((ref) => ({ toJSON: () => ref }))).toThrow(refused("copied"));
});

it("hands a codec its own types, and runs a getter only for the codec", () => {
  const encode = vi.fn<(value: object) => string>(() => "encoded");
  const { custom } = defineDatabase({
    public: {
      custom: defineTable((c) => ({
        value: c.jsonb().codec({ encode, decode }),
      })),
    },
  }).public;
  const cycle: Record<string, unknown> = {};
  cycle["self"] = [cycle];
  const get = vi.fn<() => number>(() => 1);
  const accessor = Object.defineProperty({}, "k", { enumerable: true, get });
  const bytes = new Uint8Array(4);
  const hidden = Object.defineProperty({}, "source", { value: sql.expr`1` });
  const values = [cycle, accessor, bytes, hidden, new Date(0), new Map([[cycle, 1]]), new Set([1])];
  const read = vi.spyOn(Object, "getOwnPropertyDescriptors");

  for (const value of values) {
    const { params } = from(custom)
      .where((r) => r.value.eq(value))
      .toSql();
    expect(params).toStrictEqual(['"encoded"']);
  }
  expect(encode.mock.calls).toStrictEqual(values.map((value) => [value]));
  expect(get).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledWith(accessor);
  expect(read).not.toHaveBeenCalledWith(bytes);
  read.mockRestore();
});

it("leaves a column with no codec to its JSON, and a codec on another type alone", () => {
  const value = { note: sql.expr`1`, toJSON: () => ({ a: 1 }) };
  expect(rendering((r) => r.plain.eq(widen(value)))().params).toStrictEqual(['{"a":1}']);
  const label = { name: "a", note: sql.expr`1` };
  expect(rendering((r) => r.label.eq(label))().params).toStrictEqual(["a"]);
});
