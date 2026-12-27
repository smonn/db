// PROTOTYPE, never merged. The statement each cell runs: through today's builder, or with the parts
// a variant's caller renders spliced into the same text.
import type { Table } from "../../src/runtime/definition/index.ts";
import { decoderOf } from "../../src/runtime/query/codecs.ts";
import {
  from,
  insert,
  update,
  type Orderable,
  type Predicate,
  type Query,
  type Selection,
  type Statement,
} from "../../src/runtime/query/index.ts";
import {
  columnIdentifier,
  qualifiedColumn,
  type ColumnSource,
} from "../../src/runtime/query/refs.ts";
import { fragment, identifier, type Fragment } from "../../src/runtime/sql/index.ts";
import { tables, twin, type Kind, type Use } from "./kinds.ts";

/** What one cell binds: a value, a list for `in`, a pattern, or nothing. */
export type Input = { readonly id: number; readonly operand?: unknown };

/** Decodes the output `v`, absent when the driver's value is returned as is. */
export type Built = Statement & { readonly decode?: ((value: unknown) => unknown) | undefined };
export type Build = (kind: Kind, use: Use, input: Input) => Built;

type AnyRef = {
  eq(operand: unknown): Predicate;
  lt(operand: unknown): Predicate;
  in(values: unknown): Predicate;
  notIn(values: unknown): Predicate;
  includes(value: unknown): Predicate;
  like(pattern: unknown): Predicate;
  ilike(pattern: unknown): Predicate;
  isNull(): Predicate;
  asc(): Orderable;
  readonly name: string;
};
type AnyRefs = Record<string, AnyRef>;
type AnySelect = Query<unknown> & {
  where(pick: (refs: AnyRefs) => Predicate): AnySelect;
  orderBy(pick: (refs: AnyRefs) => readonly Orderable[]): AnySelect;
  select(pick: (refs: AnyRefs) => Selection): AnySelect;
  innerJoin(table: Table, on: (a: AnyRefs, b: AnyRefs) => Predicate): AnyJoin;
};
type AnyJoin = {
  select(pick: (a: AnyRefs, b: AnyRefs) => Selection): AnyJoin & Query<unknown>;
  orderBy(pick: (a: AnyRefs, b: AnyRefs) => readonly Orderable[]): AnyJoin;
};
type AnyWrite = Statement & {
  where(pick: (refs: AnyRefs) => Predicate): AnyWrite;
  returning(pick: (refs: AnyRefs) => Selection): Query<unknown>;
  onConflict(pick: (refs: AnyRefs) => unknown): {
    doUpdate(set: (existing: AnyRefs) => object): Statement;
  };
};

const read = (table: Table) => from(table) as unknown as AnySelect;
const inserted = (row: object) => insert(tables.w).values(row as never) as unknown as AnyWrite;
const updated = (table: Table, row: object) =>
  update(table).set(row as never) as unknown as AnyWrite;

function decoded(query: Query<unknown>): Built {
  const decode = decoderOf(query);
  return {
    toSql: () => query.toSql(),
    decode: decode === undefined ? undefined : (v) => decode({ v })["v"],
  };
}

export const today: Build = ({ key }, use, { id, operand }) => {
  const where = (pick: (ref: AnyRef, refs: AnyRefs) => Predicate) =>
    read(tables.t)
      .where((r) => pick(r[key]!, r))
      .orderBy((r) => [r["id"]!.asc()])
      .select((r) => ({ id: r["id"]! as never }));
  switch (use) {
    case "insert":
      return inserted({ id, [key]: operand });
    case "updateSet":
      return updated(tables.w, { [key]: operand }).where((r) => r["id"]!.eq(id));
    case "doUpdate":
      return inserted({ id })
        .onConflict((r) => [r["id"]])
        .doUpdate(() => ({ [key]: operand }));
    case "doUpdateColumn":
      return inserted({ id })
        .onConflict((r) => [r["id"]])
        .doUpdate((e) => ({ [key]: e[twin(key)] }));
    case "eq":
      return where((c) => c.eq(operand));
    case "lt":
      return where((c) => c.lt(operand));
    case "eqColumn":
      return where((c, r) => c.eq(r[twin(key)]));
    case "ltColumn":
      return where((c, r) => c.lt(r[twin(key)]));
    case "joinOn":
      return read(tables.t)
        .innerJoin(tables.u, (a, b) => a[key]!.eq(b[key]))
        .orderBy((a, b) => [a["id"]!.asc(), b["id"]!.asc()])
        .select((a, b) => ({ id: a["id"]! as never, other: b["id"]! as never }));
    case "in":
      return where((c) => c.in(operand));
    case "notIn":
      return where((c) => c.notIn(operand));
    case "includes":
      return where((c) => c.includes(operand));
    case "like":
      return where((c) => c.like(operand));
    case "ilike":
      return where((c) => c.ilike(operand));
    case "isNull":
      return where((c) => c.isNull());
    case "orderBy":
      return read(tables.t)
        .orderBy((r) => [r[key]!.asc(), r["id"]!.asc()])
        .select((r) => ({ id: r["id"]! as never }));
    case "select":
      return decoded(
        read(tables.t)
          .where((r) => r["id"]!.eq(id))
          .select((r) => ({ v: r[key]! as never })),
      );
    case "returning":
      return decoded(
        updated(tables.t, { id })
          .where((r) => r["id"]!.eq(id))
          .returning((r) => ({ v: r[key]! as never })),
      );
  }
};

/**
 * What `refs.ts` and `clauses.ts` would keep if they called a variant. Each variant writes one in
 * its `caller.ts`, against its own interface, so the two callers can be compared too.
 */
export type Caller = {
  assign(table: Table, key: string, value: unknown): Fragment;
  /** Throws, before any SQL renders, for a pair Postgres can't compare. */
  assignColumn(target: ColumnSource, value: ColumnSource, valueSql: Fragment): Fragment;
  compare(column: ColumnSource, sql: Fragment, operator: "=" | "<", value: unknown): Fragment;
  compareColumns(
    left: ColumnSource,
    leftSql: Fragment,
    operator: "=" | "<",
    right: ColumnSource,
    rightSql: Fragment,
  ): Fragment;
  matches(
    column: ColumnSource,
    sql: Fragment,
    values: readonly unknown[],
    negated: boolean,
  ): Fragment;
  includes(column: ColumnSource, sql: Fragment, value: unknown): Fragment;
  pattern(
    column: ColumnSource,
    sql: Fragment,
    operator: "like" | "ilike",
    pattern: string,
  ): Fragment;
  isNull(column: ColumnSource, sql: Fragment): Fragment;
  sortKey(column: ColumnSource, sql: Fragment): Fragment;
  /** The output's SQL, before its alias. */
  output(column: ColumnSource, sql: Fragment): Fragment;
  decoder(table: Table, key: string): ((value: unknown) => unknown) | undefined;
};

export function through(caller: Caller): Build {
  return ({ key }, use, { id, operand }) => {
    const source = (table: Table, name = key): ColumnSource => ({
      table,
      key: name,
      alias: table.name,
    });
    const { t, u, w } = tables;
    const bare = (name: string) => columnIdentifier(t, name);
    const [column, other] = [source(t), source(t, twin(key))];
    const where = (predicate: Fragment) =>
      fragment`select "id" from "public"."t" where ${predicate} order by "t"."id" asc`;
    const upsert = (cell: Fragment) =>
      fragment`insert into "public"."w" ("id") values (${id}) on conflict ("id") do update set ${bare(key)} = ${cell}`;
    const list = () => operand as readonly unknown[];
    const decode = () => caller.decoder(t, key);
    const v = identifier("v");
    switch (use) {
      case "insert":
        return fragment`insert into "public"."w" ("id", ${bare(key)}) values (${id}, ${caller.assign(w, key, operand)})`;
      case "updateSet":
        return fragment`update "public"."w" set ${bare(key)} = ${caller.assign(w, key, operand)} where "id" = ${id}`;
      case "doUpdate":
        return upsert(caller.assign(w, key, operand));
      case "doUpdateColumn": {
        const value = { ...source(w, twin(key)), schema: "public" };
        return upsert(caller.assignColumn(source(w), value, qualifiedColumn(value)));
      }
      case "eq":
        return where(caller.compare(column, bare(key), "=", operand));
      case "lt":
        return where(caller.compare(column, bare(key), "<", operand));
      case "eqColumn":
        return where(caller.compareColumns(column, bare(key), "=", other, bare(twin(key))));
      case "ltColumn":
        return where(caller.compareColumns(column, bare(key), "<", other, bare(twin(key))));
      case "joinOn": {
        const [left, right] = [source(t), source(u)];
        const on = caller.compareColumns(
          left,
          qualifiedColumn(left),
          "=",
          right,
          qualifiedColumn(right),
        );
        return fragment`select "t"."id", "u"."id" as "other" from "public"."t" inner join "public"."u" on ${on} order by "t"."id" asc, "u"."id" asc`;
      }
      case "in":
        return where(caller.matches(column, bare(key), list(), false));
      case "notIn":
        return where(caller.matches(column, bare(key), list(), true));
      case "includes":
        return where(caller.includes(column, bare(key), operand));
      case "like":
      case "ilike":
        return where(caller.pattern(column, bare(key), use, operand as string));
      case "isNull":
        return where(caller.isNull(column, bare(key)));
      case "orderBy":
        return fragment`select "id" from "public"."t" order by ${caller.sortKey(column, qualifiedColumn(column))} asc, "t"."id" asc`;
      case "select": {
        const text = fragment`select ${caller.output(column, bare(key))} as ${v} from "public"."t" where "id" = ${id}`;
        return { toSql: () => text.toSql(), decode: decode() };
      }
      case "returning": {
        const text = fragment`update "public"."t" set "id" = ${id} where "id" = ${id} returning ${caller.output(column, bare(key))} as ${v}`;
        return { toSql: () => text.toSql(), decode: decode() };
      }
    }
  };
}
