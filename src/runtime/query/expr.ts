import { fragment, verbatim, type Fragment } from "../sql/index.ts";
import type { ColumnSource } from "./value-forms.ts";

// Check a clause without rendering it, since rendering runs codecs and needs the final join list.
const byExpression = new WeakMap<object, readonly ColumnSource[]>();

function withColumns<T extends object>(value: T, columns: readonly ColumnSource[]): T {
  byExpression.set(value, columns);
  return value;
}

export function columnsOf(value: Expr | Ordering): readonly ColumnSource[] {
  return byExpression.get(value) ?? [];
}

/** One sort key for `orderBy`, made by `asc` or `desc`; a bare column sorts ascending. */
export type Ordering = { readonly "~ordering": () => Fragment };

export function isOrdering(value: unknown): value is Ordering {
  return typeof value === "object" && value !== null && "~ordering" in value;
}

/**
 * The forbidding key lets a NOT NULL `Sortable` stand in for a nullable one, so `Expr<boolean>`
 * passes for `Expr<boolean | null>`: two option types with no key in common never match.
 */
type NullsOptions = {
  readonly nulls?: "first" | "last";
  readonly "nulls needs a nullable column"?: never;
};

/** A NOT NULL column has no NULLs to place, so its options type names `nulls` in the error. */
export type Sortable<V> = null extends V
  ? {
      asc(options?: NullsOptions): Ordering;
      desc(options?: NullsOptions): Ordering;
    }
  : {
      asc(options?: { readonly "nulls needs a nullable column"?: never }): Ordering;
      desc(options?: { readonly "nulls needs a nullable column"?: never }): Ordering;
    };

function nullsOf(options: NullsOptions | undefined): Fragment {
  if (options === undefined) return fragment``;
  const unknown = Object.keys(options).filter((key) => key !== "nulls");
  if (unknown.length > 0) {
    throw new Error(`Unknown ordering option ${unknown.map((key) => `"${key}"`).join(", ")}`);
  }
  const { nulls } = options;
  if (nulls === undefined) return fragment``;
  if (nulls === "first") return fragment` nulls first`;
  if (nulls === "last") return fragment` nulls last`;
  throw new Error(`nulls must be "first" or "last", got ${JSON.stringify(nulls)}`);
}

/** `asc` and `desc` of what `sortKey` renders. */
export function sortable(
  columns: readonly ColumnSource[],
  sortKey: () => Fragment,
): Sortable<null> {
  const order = (direction: "asc" | "desc", options: NullsOptions | null | undefined): Ordering => {
    if (options === null) throw new TypeError(`${direction} expects an options object`);
    const nulls = nullsOf(options);
    return withColumns(
      { "~ordering": () => fragment`${sortKey()} ${verbatim(direction)}${nulls}` },
      columns,
    );
  };
  return {
    asc: (options) => order("asc", options),
    desc: (options) => order("desc", options),
  };
}

/**
 * An SQL expression whose value is a `V`: a column comparison, `and`, `or`, `not`, or a
 * `` sql.expr<V>`...` `` fragment. It renders when its statement does, so a codec that throws
 * rejects the query instead of the builder.
 */
export type Expr<V = unknown> = Sortable<V> & {
  readonly "~expr": () => Fragment;
  /** Type-only: the value the expression yields. */
  readonly "~value": V;
};

const exprs = new WeakSet<object>();

/** A hand-written fragment may hold any operator, so what follows or surrounds it wraps it in parentheses. */
const handWritten = new WeakSet<object>();

export function expr<V>(columns: readonly ColumnSource[], render: () => Fragment): Expr<V> {
  const made: { readonly "~expr": () => Fragment } & Sortable<null> = {
    "~expr": render,
    ...sortable(columns, () => (handWritten.has(made) ? fragment`(${render()})` : render())),
  };
  exprs.add(made);
  withColumns(made, columns);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `~value` exists only in types.
  return made as unknown as Expr<V>;
}

export function writtenExpr<V>(columns: readonly ColumnSource[], render: () => Fragment): Expr<V> {
  const made = expr<V>(columns, render);
  handWritten.add(made);
  return made;
}

export function isExpr(value: unknown): value is Expr {
  // Stryker disable next-line ConditionalExpression, LogicalOperator: 4 survivors: WeakSet.has is false for a non-object, so the checks only narrow the type.
  return typeof value === "object" && value !== null && exprs.has(value);
}

/** `term` as one operand: an `and` or `or` term, a join's `on`, or a cell of a select or an assignment. */
export function termOf(term: Expr): Fragment {
  return handWritten.has(term) ? fragment`(${term["~expr"]()})` : term["~expr"]();
}
