import { boundValues, fragment, holdsStatement, markStatement } from "../sql/index.ts";
import { readColumns } from "./clauses.ts";
import { isExpr, isOrdering, writtenExpr, type Expr } from "./expr.ts";
import { refSql, sourceOf } from "./refs.ts";
import { brand, statementKind, type Query, type Statement } from "./statement.ts";

type Sql = {
  /**
   * A whole hand-written statement, for what the builder can't express. Give the row type,
   * `` sql<Row>`select ...` ``, to read rows with `client.all` or `client.one`; without one it
   * is a Statement for `client.run`. Each interpolated value is bound as a param. A statement, an
   * Expr, an ordering, or a column ref is refused, as one inside an array or a `fragment` is. Write
   * a column or an Expr in `sql.expr`.
   *
   * The postgres.js driver binds a `Date`, or an array of them, without a type, so Postgres takes
   * the type from the other side of the comparison or assignment. That fits a column or an
   * `= any(${dates})` list. Where nothing names a type, write the cast: `${at} - interval '1 hour'`
   * fails, `${at}::timestamptz - interval '1 hour'` works, and `select ${at}` returns UTC text.
   * Each use of a repeated `$n` is typed on its own, so `$n + interval` needs a cast on every use.
   */
  (strings: TemplateStringsArray, ...values: unknown[]): Statement;
  <R>(strings: TemplateStringsArray, ...values: unknown[]): Query<R>;
  /**
   * An expression of type `V` for `where`, `select`, `returning`, `orderBy`, `values`, and `set`. A
   * column ref renders as its column, an Expr inlines in parentheses, and any other value binds
   * as a param, with no codec. It refuses a statement, so it holds no subquery, and an ordering. A
   * ref or an Expr inside an array or a `fragment` would bind as a param, so that is refused too.
   */
  expr<V = unknown>(strings: TemplateStringsArray, ...values: unknown[]): Expr<V>;
};

type Refusal = { plural: string; noun: string; hint: string };

function refusalOf(plural: string, noun: string, hint: string): Refusal {
  return { plural, noun, hint };
}

function statementRefusal(noun: string): Refusal {
  return refusalOf("statements", noun, "");
}

/** What an Expr or a ref is, where `sql.expr` can't render it in place. */
function renderedRefusal(value: unknown, within: boolean): Refusal | undefined {
  const hint = within
    ? ", which sql.expr takes only as a value of its own"
    : ", which goes in sql.expr";
  if (isExpr(value)) return refusalOf("expressions", "an Expr", hint);
  if (sourceOf(value) !== undefined) return refusalOf("column refs", "a column ref", hint);
  return undefined;
}

/**
 * What `value` is that a bound value may not be. `inlines` is whether the tag renders an Expr or
 * a ref in place, which `sql.expr` does for a whole value but never for one inside another.
 */
function refusal(value: unknown, inlines: boolean, within: boolean): Refusal | undefined {
  const kind = statementKind(value);
  if (kind !== undefined) return statementRefusal(within ? "a statement" : kind);
  if (isOrdering(value)) return refusalOf("orderings", "an ordering", ", which goes in orderBy");
  return inlines && !within ? undefined : renderedRefusal(value, within);
}

/** What an array or a fragment binds as params, whatever its items are. */
function itemsOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  return boundValues(value);
}

function heldRefusal(value: unknown, inlines: boolean): Refusal | undefined {
  if (holdsStatement(value)) return statementRefusal("a statement");
  for (const item of itemsOf(value)) {
    const found = refusal(item, inlines, true) ?? heldRefusal(item, inlines);
    if (found !== undefined) return found;
  }
  return undefined;
}

function refuseNonValues(tag: string, values: readonly unknown[], inlines: boolean): void {
  for (const [index, value] of values.entries()) {
    const own = refusal(value, inlines, false);
    if (own !== undefined) {
      throw new TypeError(
        `${tag} takes values, not ${own.plural}: value ${index + 1} is ${own.noun}${own.hint}`,
      );
    }
    const held = heldRefusal(value, inlines);
    if (held !== undefined) {
      throw new TypeError(
        `${tag} takes values, not ${held.plural}: value ${index + 1} contains ${held.noun}${held.hint}`,
      );
    }
  }
}

function statement<R>(strings: TemplateStringsArray, ...values: unknown[]): Query<R> {
  refuseNonValues("sql", values, false);
  return brand<Query<R>>(markStatement(fragment(strings, ...values)));
}

function expr<V = unknown>(strings: TemplateStringsArray, ...values: unknown[]): Expr<V> {
  refuseNonValues("sql.expr", values, true);
  return writtenExpr<V>(
    values.flatMap((value) => readColumns(value)),
    () =>
      fragment(
        strings,
        ...values.map((value) => {
          if (isExpr(value)) return fragment`(${value["~expr"]()})`;
          return refSql(value) ?? value;
        }),
      ),
  );
}

// It mutates only `statement`, which nothing else holds, so a bundler may drop an unused `sql`.
// oxlint-disable-next-line eslint/no-inline-comments -- A bundler reads the annotation only inline.
export const sql: Sql = /* @__PURE__ */ Object.assign(statement, { expr });
