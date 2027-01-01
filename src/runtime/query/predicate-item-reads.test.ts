import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { from, sql } from "./index.ts";

type Named = { name: string };
const encode = vi.fn<(value: Named) => string>((value) => value.name);
const save = vi.fn<(value: unknown) => string>((value) => JSON.stringify(value));
const json = { encode: save, decode: (): unknown => null };

const { things } = defineDatabase({
  public: {
    things: defineTable((c) => ({
      title: c.text(),
      label: c.text().codec({ encode, decode: (name) => ({ name }) }),
      tags: c
        .text()
        .codec({ encode, decode: (name) => ({ name }) })
        .array(),
      words: c.text().array(),
      saved: c.text().codec(json),
      lists: c.text().codec(json).array(),
    })),
  },
}).public;

const query = from(things);
type Row = Parameters<Parameters<typeof query.where>[0]>[0];
type Call = readonly [column: keyof Row, method: string];

/** The params bound when `method` gets a value its type refuses, as a cast would pass it. */
function bind([column, method]: Call, value: (r: Row) => unknown): readonly unknown[] {
  return query
    .where((r) => {
      const called: unknown = Reflect.get(r[column], method);
      if (typeof called !== "function") throw new TypeError(`No method ${method}`);
      const predicate: unknown = Reflect.apply(called, r[column], [value(r)]);
      return sql.expr<boolean>`${predicate}`;
    })
    .toSql().params;
}

/** An array whose one item is a getter that returns `first`, then `later`. */
function changing(first: unknown, later: unknown) {
  const get = vi.fn<() => unknown>(() => later).mockReturnValueOnce(first);
  return { array: Object.defineProperty([null], 0, { enumerable: true, get }), get };
}

function iterating(array: unknown[], seen: unknown[]): unknown[] {
  return Object.defineProperty(array, Symbol.iterator, { value: () => seen.values() });
}

const refusal = /with a column or SQL expression as a value/u;

beforeEach(() => {
  encode.mockClear();
  save.mockClear();
});

describe.each([
  ["in on a codec's column", ["label", "in"], { name: "a" }, { name: "b" }],
  ["notIn on a plain column", ["title", "notIn"], "a", "b"],
  ["eq on a codec's array column", ["tags", "eq"], { name: "a" }, { name: "b" }],
  ["ne on a plain array column", ["words", "ne"], "a", "b"],
] as const)("%s", (_, call, a, b) => {
  it("reads a changing getter once, and binds the value it checked", () => {
    const { array, get } = changing(a, b);
    expect(bind(call, () => array)).toStrictEqual(['{"a"}']);
    expect(get).toHaveBeenCalledOnce();
    expect(bind(call, (r) => changing(a, r.title).array)).toStrictEqual(['{"a"}']);
  });

  it("refuses a ref that a getter returns first, before a codec runs", () => {
    expect(() => bind(call, (r) => changing(r.title, a).array)).toThrow(refusal);
    expect(encode).not.toHaveBeenCalled();
  });

  it("checks the indexed items, whatever a custom iterator yields", () => {
    expect(() => bind(call, (r) => iterating([r.title], [a]))).toThrow(refusal);
    expect(encode).not.toHaveBeenCalled();
    expect(bind(call, (r) => iterating([a], [r.title]))).toStrictEqual(['{"a"}']);
  });
});

it("hands a codec each item itself, and leaves a hole in a list to the array text", () => {
  const item: Named = { name: "a" };
  const sparse = Object.assign([], { length: 3, 1: item });
  expect(bind(["label", "in"], () => sparse)).toStrictEqual(['{,"a",}']);
  expect(encode.mock.calls).toStrictEqual([[item]]);
  expect(encode.mock.calls[0]?.[0]).toBe(item);
});

it.each([
  ["eq on a scalar column", ["saved", "eq"]],
  ["includes on an array column", ["lists", "includes"]],
] as const)("hands a codec its own array, not a copy, for %s", (_, call) => {
  const list = ["a"];
  bind(call, () => list);
  expect(save.mock.calls[0]?.[0]).toBe(list);
});

it("checks a codec's own array by index, and leaves its getters to the codec", () => {
  const { array, get } = changing("a", "b");
  expect(bind(["saved", "eq"], () => array)).toStrictEqual(['["a"]']);
  expect(get).toHaveBeenCalledOnce();
  expect(bind(["saved", "in"], () => [changing("a", "b").array])).toStrictEqual([
    String.raw`{"[\"a\"]"}`,
  ]);
  const sparse = Object.assign([], { 1: "a" });
  expect(bind(["saved", "eq"], () => sparse)).toStrictEqual(['[null,"a"]']);
  expect(() => bind(["saved", "in"], (r) => [["a", r.title]])).toThrow(refusal);
  expect(() => bind(["saved", "eq"], (r) => iterating([r.title], ["a"]))).toThrow(refusal);
});
