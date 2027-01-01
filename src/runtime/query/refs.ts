import type {
  ComparableClass,
  JsonClass,
  ScalarClass,
  SqlClass,
  Table,
} from "../definition/index.ts";
import { fragment, identifier, join, type Fragment } from "../sql/index.ts";
import { columnsOf, expr, sortable, termOf } from "./expr.ts";
import type { Expr, Ordering, Sortable } from "./expr.ts";
import { valueGuard, type ValueOperand } from "./predicate-values.ts";
import {
  assertComparable,
  columnSides,
  sides,
  type ColumnSource,
  type Side,
} from "./value-forms.ts";

type Column = Table["columns"][string];

/** An SQL expression that always yields a boolean. */
export type Predicate = Expr<boolean>;

type Comparison<V> = Expr<boolean | (null extends V ? null : never)>;
type BooleanExpr = Expr<boolean | null>;

type NullChecks = {
  isNull(): Predicate;
  isNotNull(): Predicate;
};

/** What `select` needs from a column; every ColumnRef is one. */
type SelectableColumn<V> = {
  readonly name: string;
  /** Type-only: the value this column yields when selected. */
  readonly "~value"?: V;
};

/** An array column takes `includes` in place of these: `= any($1)` would compare the array with each item. */
type SetMatches<V, S extends SqlClass> = {
  in<O>(values: readonly NonNullable<V>[] & ValueOperand<O, S, RefBrand>): Comparison<V>;
  notIn<O>(values: readonly NonNullable<V>[] & ValueOperand<O, S, RefBrand>): Comparison<V>;
};

/** An array column's element, as `includes` takes it: NULL never matches. */
type Element<V> = NonNullable<V> extends readonly (infer E)[] ? NonNullable<E> : never;

/** `ANY` can yield NULL when the array has a NULL element and no match. */
type ArrayMatches<V, S extends SqlClass> = {
  includes<O>(value: Element<V> & ValueOperand<O, S, RefBrand>): BooleanExpr;
};

type PatternMatches<V> = {
  like(pattern: string): Comparison<V>;
  ilike(pattern: string): Comparison<V>;
};

/**
 * A column as the other side of a comparison: any column of the same SQL type class, nullable or
 * not, whatever its TypeScript type, since Postgres compares `integer` with `bigint` but not `uuid`
 * with `text`.
 */
type ColumnOperand<S extends SqlClass, V = unknown> = { readonly "~class": S } & Pick<
  SelectableColumn<V>,
  "~value"
>;

type OperandValue<O> = O extends ColumnOperand<SqlClass> ? O["~value"] : never;

declare const columnRef: unique symbol;
type RefBrand = { readonly [columnRef]: true };
// A ref can fit a document structurally, and "~class" is a valid JSON key.
type ComparisonValue<V> = NonNullable<V> & { readonly [columnRef]?: never };
type Operand<V, S extends SqlClass, O, R> = (ComparisonValue<V> | ColumnOperand<S, R>) &
  ValueOperand<Exclude<O, RefBrand>, S, RefBrand>;
type ComparisonMethods<V, S extends SqlClass> = {
  eq<O, R = never>(operand: Operand<V, S, O, R>): Comparison<V | NoInfer<R>>;
  ne<O, R = never>(operand: Operand<V, S, O, R>): Comparison<V | NoInfer<R>>;
  gt<O, R = never>(operand: Operand<V, S, O, R>): Comparison<V | NoInfer<R>>;
  gte<O, R = never>(operand: Operand<V, S, O, R>): Comparison<V | NoInfer<R>>;
  lt<O, R = never>(operand: Operand<V, S, O, R>): Comparison<V | NoInfer<R>>;
  lte<O, R = never>(operand: Operand<V, S, O, R>): Comparison<V | NoInfer<R>>;
};

// With no declared fields the optional symbol alone rejects ordinary values. Infer the
// operand only then, since inference would bypass excess property checks on typed documents.
type BroadComparison<V, S extends SqlClass> = <O extends NonNullable<V>>(
  operand: O &
    (Extract<O, RefBrand> extends ColumnOperand<S> ? unknown : never) &
    ValueOperand<Exclude<O, RefBrand>, S, RefBrand>,
) => Comparison<V | OperandValue<O>>;
type Comparisons<V, S extends SqlClass> = ComparisonMethods<V, S> &
  ([object, keyof NonNullable<V>] extends [V, never]
    ? Record<keyof ComparisonMethods<V, S>, BroadComparison<V, S>>
    : unknown);

/**
 * `S` is the column's SQL type class. A union offers a call only when every member does.
 * A comparison takes a value, which binds through the column's codec, or a column, which runs none.
 */
export type ColumnRef<V, S extends SqlClass = ComparableClass> = SelectableColumn<V> &
  RefBrand &
  ColumnOperand<S, V> &
  (null extends V ? NullChecks : unknown) &
  (Record<ComparableClass, Sortable<V> & Comparisons<V, S>> & Record<JsonClass, unknown>)[S] &
  ([S] extends [Exclude<ScalarClass, "json">] ? SetMatches<V, S> : unknown) &
  ([S] extends [Exclude<`${ScalarClass}[]`, "json[]">] ? ArrayMatches<V, S> : unknown) &
  ([S] extends ["text"] ? PatternMatches<V> : unknown);

/** The SQL type class of each key of a row `R`. */
export type Classes<R, S extends SqlClass = SqlClass> = { readonly [K in keyof R]: S };
export type ComparableClasses<R> = Classes<R, ComparableClass>;

/** Typed over the row and its classes, not its Table, so an error prints the row's keys. */
export type Refs<R, C extends Classes<R> = ComparableClasses<R>> = {
  // Remapping with `as` prevents a generic key from indexing Refs<R>.
  readonly [K in keyof R & string]-?: ColumnRef<R[K], C[K]>;
};

/** Each value is a column or an Expr, under the key that names its output. */
export type Selection = Record<string, SelectableColumn<unknown> | Expr>;

// Distribute over a conditional selection's column and Expr alternatives.
type SelectedValue<S> =
  S extends Expr<infer V> ? V : S extends SelectableColumn<infer V> ? V : never;

export type Selected<S extends Selection> = {
  -readonly [K in keyof S]: SelectedValue<S[K]>;
};

/** What `orderBy` takes: an ordering, or a bare column or Expr, which sorts ascending. */
export type Orderable =
  | Ordering
  | (SelectableColumn<unknown> & RefBrand & ColumnOperand<ComparableClass>)
  | Expr;

/** The column each ref reads, so a template, `select`, `orderBy`, and `eq` can tell a ref from a value. */
const refEntries = new WeakMap<object, Side>();
const guard = valueGuard((value) => entryOf(value) !== undefined);

/** Runtime refs have all methods. The brands exist only in types. */
type AnyRef = Omit<ColumnRef<string | null, "text">, "~class" | typeof columnRef> &
  ArrayMatches<string[], "text[]">;

/** Whether refs render qualified by their table's alias, as they do while a joined query renders. */
let qualifying = false;

/**
 * Runs `render` with every ref qualified by its alias when `qualified`. A ref renders when its
 * statement does, so a `where` written before a join still renders qualified once joined.
 */
export function renderQualified<T>(qualified: boolean, render: () => T): T {
  const outer = qualifying;
  qualifying = qualified;
  try {
    return render();
  } finally {
    qualifying = outer;
  }
}

/** Always qualified: in `order by`, a bare name means an output alias of that name first. */
export function qualifiedColumn({ table, key, alias, schema }: ColumnSource): Fragment {
  const qualified = fragment`${identifier(alias)}.${columnIdentifier(table, key)}`;
  return schema === undefined ? qualified : fragment`${identifier(schema)}.${qualified}`;
}

export function columnSql(source: ColumnSource): Fragment {
  return qualifying ? qualifiedColumn(source) : columnIdentifier(source.table, source.key);
}

function entryOf(value: unknown): Side | undefined {
  // Stryker disable next-line ConditionalExpression, LogicalOperator: 4 survivors: WeakMap.get is undefined for a non-object, so the checks only narrow the type.
  return typeof value === "object" && value !== null ? refEntries.get(value) : undefined;
}

function refOf(source: ColumnSource, definition: Column): AnyRef {
  const column = () => columnSql(source);
  const columns = [source];
  const predicate = (render: () => Fragment): BooleanExpr => expr(columns, render);
  const side = { source, definition, sql: column };
  const compare = (operator: Fragment, operand: unknown) => {
    const other = entryOf(operand);
    const render =
      other === undefined
        ? () => sides(side, { kind: "value", value: operand }, guard)
        : columnSides(side, other);
    return expr<boolean | null>(other === undefined ? columns : [source, other.source], () => {
      const [left, right] = render();
      return fragment`${left} ${operator} ${right}`;
    });
  };
  const bound = (
    operand: Parameters<typeof sides>[1],
    render: (...pair: ReturnType<typeof sides>) => Fragment,
  ) => predicate(() => render(...sides(side, operand, guard)));
  const matches = (value: readonly unknown[], negated: boolean) =>
    bound({ kind: "list", value }, (left, list) =>
      negated ? fragment`${left} <> all(${list})` : fragment`${left} = any(${list})`,
    );
  const pattern = (operator: Fragment, value: string) =>
    bound({ kind: "pattern", value }, (left, right) => fragment`${left} ${operator} ${right}`);
  const ref: AnyRef = {
    name: source.key,
    eq: (value) => compare(fragment`=`, value),
    ne: (value) => compare(fragment`<>`, value),
    gt: (value) => compare(fragment`>`, value),
    gte: (value) => compare(fragment`>=`, value),
    lt: (value) => compare(fragment`<`, value),
    lte: (value) => compare(fragment`<=`, value),
    in: (values) => matches(values, false),
    notIn: (values) => matches(values, true),
    includes: (value) =>
      bound({ kind: "element", value }, (array, item) => fragment`${item} = any(${array})`),
    like: (value) => pattern(fragment`like`, value),
    ilike: (value) => pattern(fragment`ilike`, value),
    ...sortable(columns, () => qualifiedColumn(source)),
    isNull: () => expr(columns, () => fragment`${column()} is null`),
    isNotNull: () => expr(columns, () => fragment`${column()} is not null`),
  };
  refEntries.set(ref, side);
  return ref;
}

/**
 * Throws when Postgres can't compare the columns refs `left` and `right` read; a value that is no
 * ref passes. `doUpdate` holds an assignment to this too, which is stricter than Postgres: it
 * assigns some pairs it won't compare, such as `text[]` and `varchar[]`.
 */
export function assertComparableRefs(left: unknown, right: unknown): void {
  const [first, second] = [entryOf(left), entryOf(right)];
  if (first !== undefined && second !== undefined) {
    assertComparable(first, second);
  }
}

/** The column `value` reads; `undefined` for a value that is no ref. */
export function sourceOf(value: unknown): ColumnSource | undefined {
  return entryOf(value)?.source;
}

/** The bare column a ref renders inside a template; `undefined` for a value that is no ref. */
export function refSql(value: unknown): Fragment | undefined {
  const source = sourceOf(value);
  return source === undefined ? undefined : columnSql(source);
}

/** `schema` qualifies each ref by schema too, as an upsert's existing row needs. */
export function refsOf<R, C extends Classes<R> = ComparableClasses<R>>(
  table: Table,
  alias: string = table.name,
  schema?: string,
): Refs<R, C> {
  const refs = Object.fromEntries(
    Object.entries(table.columns).map(([key, definition]) => [
      key,
      refOf({ table, key, alias, schema }, definition),
    ]),
  );
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.fromEntries loses the keys.
  return refs as unknown as Refs<R, C>;
}

/** The concrete tuple gives inline `sql.expr` fragments a nullable boolean context. */
type BooleanTerms = [first: Expr<boolean | null>, ...rest: Expr<boolean | null>[]];

function combine<V>(separator: Fragment, terms: readonly BooleanExpr[]): Comparison<V> {
  return expr(
    terms.flatMap((term) => columnsOf(term)),
    () => {
      const inner = join(
        terms.map((term) => termOf(term)),
        separator,
      );
      return fragment`(${inner})`;
    },
  );
}

export function and<T extends BooleanTerms>(
  ...terms: T | BooleanTerms
): Comparison<T[number]["~value"]> {
  return combine<T[number]["~value"]>(fragment` and `, terms);
}

export function or<T extends BooleanTerms>(
  ...terms: T | BooleanTerms
): Comparison<T[number]["~value"]> {
  return combine<T[number]["~value"]>(fragment` or `, terms);
}

export function not<V extends boolean | null>(term: Expr<V | boolean | null>): Comparison<V> {
  return expr(columnsOf(term), () => fragment`not (${term["~expr"]()})`);
}

/** The column of key `key` as SQL names it, once `defineDatabase` mapped it. */
export function columnIdentifier(table: Table, key: string): Fragment {
  return identifier(table.columnNames[key] ?? key);
}
