import { describe, expect, it } from "vitest";
import { defineDatabase, defineTable, type ComparableClass } from "../definition/index.ts";
import { from } from "./from.ts";
import type { ColumnRef, Orderable, Refs } from "./refs.ts";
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
