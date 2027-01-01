import { describe, expect, expectTypeOf, it } from "vitest";
import { defineDatabase, defineTable, type ComparableClass } from "../definition/index.ts";
import { from } from "./from.ts";
import type { Ordering } from "./expr.ts";
import type { ColumnRef, Orderable, Refs, Selection } from "./refs.ts";
import { sql } from "./sql.ts";

const { scores, labels } = defineDatabase({
  public: {
    scores: defineTable((c) => ({
      id: c.text().notNull(),
      points: c.integer().notNull(),
      note: c.text(),
    })),
    labels: defineTable((c) => ({
      score: c.text().notNull(),
      body: c.jsonb(),
      tags: c.text().array().notNull(),
    })),
  },
}).public;
const ALL = '"id", "points", "note"';

const anyRef = <V, S extends ComparableClass>(ref: ColumnRef<V, S>): Orderable => ref;
const keyRefs = <T, K extends keyof T & string>(s: Refs<T>, first: K, second: K): Orderable[] => [
  s[first],
  s[second],
];
const nameOf = (term: Orderable) => ("name" in term ? term.name.toUpperCase() : "");
const selectTerm = (term: Exclude<Orderable, Ordering>): Selection => ({ value: term });
const orderedBare = <K extends "points" | "note">(first: K, second: K) =>
  from(scores).orderBy((s) => [s[first], s[second]]);

describe("orderBy terms", () => {
  it("take a ref a generic helper picked", () => {
    expect(orderedBare("note", "points").toSql().text).toBe(
      `select ${ALL} from "public"."scores" order by "scores"."note", "scores"."points"`,
    );
    const query = from(scores).orderBy((s) => [anyRef(s.id), ...keyRefs(s, "points", "note")]);
    expect(query.toSql().text).toBe(
      `select ${ALL} from "public"."scores" order by "scores"."id", "scores"."points", "scores"."note"`,
    );
  });

  it("read a ref's name, and select a term that is no ordering", () => {
    const query = from(scores).select((s) => {
      expect(nameOf(s.note)).toBe("NOTE");
      return selectTerm(s.note);
    });
    expect(query.toSql().text).toBe('select "note" as "value" from "public"."scores"');
  });

  it("take nullable joined, jsonb, and array refs, Exprs, and orderings", () => {
    const query = from(scores)
      .leftJoin(labels, (s, l) => l.score.eq(s.id))
      .orderBy((_s, l) => [l.score, l.body, l.tags])
      .select((s) => ({ id: s.id }))
      .orderBy((s, l) => [s.note, sql.expr`2`, l.score.eq("a"), l.score.desc()]);
    expect(query.toSql().text).toBe(
      'select "scores"."id" from "public"."scores" left join "public"."labels" on "labels"."score" = "scores"."id" order by "labels"."score", "labels"."body", "labels"."tags", "scores"."note", 2, "labels"."score" = $1, "labels"."score" desc',
    );
  });
});

describe("a named object or a table as an orderBy term", () => {
  const named = { name: "id" };
  const single = from(scores);
  const selected = single.select((s) => ({ id: s.id }));
  const joined = single.leftJoin(labels, (s, l) => l.score.eq(s.id));
  const joinedSelected = joined.select((s) => ({ id: s.id }));
  const first = "orderBy: term 1 is no column, Expr, or ordering";
  const second = "orderBy: term 2 is no column, Expr, or ordering";

  it("is no Orderable", () => {
    expectTypeOf<typeof named>().not.toExtend<Orderable>();
    expectTypeOf<{ name: string; "~class": "text" }>().not.toExtend<Orderable>();
    expectTypeOf<typeof scores>().not.toExtend<Orderable>();
    expectTypeOf<(typeof named)[]>().not.toExtend<Orderable[]>();
    expectTypeOf<(typeof scores)[]>().not.toExtend<Orderable[]>();
  });

  it("is refused before select", () => {
    // @ts-expect-error -- a named object is no column
    expect(() => single.orderBy(() => named)).toThrow(first);
    // @ts-expect-error -- a table is no column
    expect(() => single.orderBy(() => scores)).toThrow(first);
    // @ts-expect-error -- a named object is no column
    expect(() => single.orderBy((s) => [s.id, named])).toThrow(second);
    // @ts-expect-error -- a table is no column
    expect(() => single.orderBy((s) => [s.id, scores])).toThrow(second);
  });

  it("is refused after select", () => {
    // @ts-expect-error -- a named object is no column
    expect(() => selected.orderBy(() => named)).toThrow(first);
    // @ts-expect-error -- a table is no column
    expect(() => selected.orderBy(() => scores)).toThrow(first);
    // @ts-expect-error -- a named object is no column
    expect(() => selected.orderBy((s) => [s.id, named])).toThrow(second);
    // @ts-expect-error -- a table is no column
    expect(() => selected.orderBy((s) => [s.id, scores])).toThrow(second);
  });

  it("is refused on a join before select", () => {
    // @ts-expect-error -- a named object is no column
    expect(() => joined.orderBy(() => named)).toThrow(first);
    // @ts-expect-error -- a table is no column
    expect(() => joined.orderBy(() => scores)).toThrow(first);
    // @ts-expect-error -- a named object is no column
    expect(() => joined.orderBy((s) => [s.id, named])).toThrow(second);
    // @ts-expect-error -- a table is no column
    expect(() => joined.orderBy((s) => [s.id, scores])).toThrow(second);
  });

  it("is refused on a join after select", () => {
    // @ts-expect-error -- a named object is no column
    expect(() => joinedSelected.orderBy(() => named)).toThrow(first);
    // @ts-expect-error -- a table is no column
    expect(() => joinedSelected.orderBy(() => scores)).toThrow(first);
    // @ts-expect-error -- a named object is no column
    expect(() => joinedSelected.orderBy((s) => [s.id, named])).toThrow(second);
    // @ts-expect-error -- a table is no column
    expect(() => joinedSelected.orderBy((s) => [s.id, scores])).toThrow(second);
  });
});
