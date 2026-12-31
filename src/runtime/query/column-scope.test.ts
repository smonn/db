import { expect, expectTypeOf, it } from "vitest";
import { defineDatabase, defineTable } from "../definition/index.ts";
import {
  and,
  deleteFrom,
  from,
  insert,
  not,
  sql,
  update,
  type ColumnRef,
  type Expr,
  type Predicate,
} from "./index.ts";

const { users, posts } = defineDatabase({
  public: {
    users: defineTable((c) => ({
      id: c.integer().primaryKey(),
      doc: c.jsonb(),
      profile: c.jsonb<{ name: string }>().notNull(),
    })),
    posts: defineTable((c) => ({
      id: c.integer().primaryKey(),
      authorId: c.integer().name("author_id"),
      title: c.text().notNull(),
      metadata: c.jsonb<{ title: string }>(),
    })),
  },
}).public;

it("compares jsonb with values and other jsonb columns, even across document shapes", () => {
  void from(users).innerJoin(posts, (u, p) => {
    // @ts-expect-error -- Postgres has no jsonb = text operator.
    void u.doc.eq(p.title);
    // @ts-expect-error -- A ref's name also fits the profile document.
    void u.profile.ne(p.title);
    expectTypeOf(u.profile.eq({ name: "a" })).toEqualTypeOf<Predicate>();
    expectTypeOf(u.profile.eq(p.metadata)).toEqualTypeOf<Expr<boolean | null>>();
    return u.doc.eq(p.metadata);
  });
});

function compareDocument(useColumn: boolean) {
  return from(users)
    .innerJoin(posts, (u, p) => u.id.eq(p.authorId))
    .select((u, p) => {
      // @ts-expect-error -- Both possible columns must be jsonb.
      void u.doc.eq(useColumn ? p.metadata : p.title);
      return { matches: u.doc.eq(useColumn ? p.metadata : { title: "a" }) };
    });
}

it("compares untyped jsonb with a choice of a document or a jsonb column", () => {
  const query = compareDocument(true);
  expectTypeOf<(typeof query)["~row"]>().toEqualTypeOf<{ matches: boolean | null }>();
  expect(query.toSql().text).toContain('"users"."doc" = "posts"."metadata"');
  expect(compareDocument(false).toSql().params).toStrictEqual(['{"title":"a"}']);
});

it("allows a value or a matching column without losing the operand's nullability", () => {
  expectTypeOf(
    (doc: ColumnRef<unknown, "jsonb">, operand: { a: number } | ColumnRef<string, "text">) => {
      // @ts-expect-error -- The operand can be a text column.
      return doc.eq(operand);
    },
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
  expectTypeOf(
    (doc: ColumnRef<object, "jsonb">, operand: { a: number } | ColumnRef<object | null, "jsonb">) =>
      doc.eq(operand),
  ).returns.toEqualTypeOf<Expr<boolean | null>>();
});

it("keeps ref and ordering keys available to JSON documents", () => {
  const doc = { "~class": "text", "~ordering": "desc" };
  const query = update(users)
    .set({ doc })
    .where((u) => u.doc.eq(doc));
  expect(query.toSql().params).toStrictEqual([JSON.stringify(doc), JSON.stringify(doc)]);
});

it("checks each clause against the tables visible when it is built", () => {
  void from(posts).select((p) => {
    const base = from(users).where((u) => u.id.gt(0));
    const foreign = '"posts"."author_id"';
    expect(() => base.where((u) => u.id.eq(p.authorId))).toThrow(foreign);
    expect(() => base.select(() => ({ id: p.authorId }))).toThrow(foreign);
    expect(() => base.orderBy(() => p.authorId)).toThrow(foreign);
    expect(() => base.orderBy(() => p.authorId.desc())).toThrow(foreign);
    expect(() => base.innerJoin(users, (u) => p.authorId.eq(u.id))).toThrow(foreign);

    const joined = base.innerJoin(posts, (u) => u.id.eq(p.authorId)).select((u) => ({ id: u.id }));
    expect(joined.toSql().text).toContain(
      'on "users"."id" = "posts"."author_id" where "users"."id" > $1',
    );
    return { id: p.id };
  });
});

it("checks the table as well as its alias", () => {
  const other = defineDatabase({ archive: { users: defineTable((c) => ({ id: c.integer() })) } });
  void from(other.archive.users).select((a) => {
    expect(() => from(users).where((u) => u.id.eq(a.id))).toThrow('"users"."id"');
    return { id: a.id };
  });
  void from(users).innerJoin(users, (u, second) => {
    expect(() => from(users).select(() => ({ id: second.id }))).toThrow('"users_2"."id"');
    return u.id.eq(second.id);
  });
});

it("tracks columns inside predicates, templates and expression orderings", () => {
  void from(posts).select((p) => {
    const base = from(users);
    const foreign = '"posts"."author_id"';
    expect(() => base.where((u) => and(u.id.eq(1), not(p.authorId.isNull())))).toThrow(foreign);
    expect(() => base.where(() => p.authorId.isNotNull())).toThrow(foreign);
    expect(() => base.where(() => p.authorId.in([1]))).toThrow(foreign);
    expect(() => base.orderBy(() => sql.expr`${sql.expr`${p.authorId}`}`.asc())).toThrow(foreign);
    expect(() => base.select(() => ({ missing: p.id.gt(0) }))).toThrow('"posts"."id"');
    return { id: p.id };
  });
});

it("checks write predicates, assignments, values and returning at construction", () => {
  void from(posts).select((p) => {
    const foreign = '"posts"."id"';
    const value = sql.expr<number>`${p.id}`;
    const change = update(users).set({ id: 1 });
    const remove = deleteFrom(users);
    expect(() => change.where((u) => u.id.eq(p.id))).toThrow(foreign);
    expect(() => remove.where((u) => p.id.gt(u.id))).toThrow(foreign);
    expect(() => change.allRows().returning(() => ({ id: p.id }))).toThrow(foreign);
    expect(() => update(users).set({ id: value })).toThrow(foreign);
    expect(() => update(users).set({ id: () => value })).toThrow(foreign);
    expect(() => insert(users).values({ id: value, profile: { name: "a" } })).toThrow(foreign);
    const conflict = insert(users)
      .values({ id: 1, profile: { name: "a" } })
      .onConflict((u) => [u.id]);
    expect(() => conflict.doUpdate(() => ({ id: value }))).toThrow(foreign);
    expect(() => conflict.doUpdate(() => ({ id: p.id }))).toThrow(foreign);
    expect(() => conflict.doUpdate(() => ({ id: 2 })).where(() => p.id.eq(1))).toThrow(foreign);
    return { id: p.id };
  });
});

it("only allows excluded inside the conflict action and no input columns in values", () => {
  const added = insert(posts).values({ id: 1, title: "a" });
  void added
    .onConflict((p) => [p.id])
    .doUpdate((existing, excluded) => {
      expect(() => added.returning(() => ({ id: excluded.id }))).toThrow('"excluded"."id"');
      expect(() =>
        insert(posts).values({ id: sql.expr<number>`${existing.id}`, title: "b" }),
      ).toThrow('"posts"."id"');
      return { title: excluded.title };
    });
});
