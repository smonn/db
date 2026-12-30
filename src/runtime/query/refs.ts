import type { ScalarClass, SqlClass, Table } from "../definition/index.ts";
import { fragment, identifier, join, type Fragment } from "../sql/index.ts";
import { expr, sortable, termOf, type Expr, type Ordering, type Sortable } from "./expr.ts";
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
type SetMatches<V> = {
  in(values: readonly NonNullable<V>[]): Comparison<V>;
  notIn(values: readonly NonNullable<V>[]): Comparison<V>;
};

/** An array column's element, as `includes` takes it: NULL never matches. */
type Element<V> = NonNullable<V> extends readonly (infer E)[] ? NonNullable<E> : never;

/** `ANY` can yield NULL when the array has a NULL element and no match. */
type ArrayMatches<V> = { includes(value: Element<V>): BooleanExpr };

type PatternMatches<V> = {
  like(pattern: string): Comparison<V>;
  ilike(pattern: string): Comparison<V>;
};

/**
 * A column as the other side of a comparison: any column of the same SQL type class, nullable or
 * not, whatever its TypeScript type, since Postgres compares `integer` with `bigint` but not `uuid`
 * with `text`.
 */
type ColumnOperand<S extends SqlClass> = { readonly "~class": S } & Pick<
  SelectableColumn<unknown>,
  "~value"
>;

type OperandValue<O> = O extends ColumnOperand<SqlClass> ? O["~value"] : never;

/**
 * `S` is the column's SQL type class. Each test wraps it in a tuple, so a union such as the
 * default offers a call only when every member does. A comparison takes a value, which binds
 * through the column's codec, or a column, which runs none.
 */
export type ColumnRef<V, S extends SqlClass = SqlClass> = SelectableColumn<V> &
  Sortable<V> &
  (null extends V ? NullChecks : unknown) &
  ([S] extends [ScalarClass] ? SetMatches<V> : unknown) &
  ([S] extends [`${string}[]`] ? ArrayMatches<V> : unknown) &
  ([S] extends ["text"] ? PatternMatches<V> : unknown) & {
    /** Type-only: the column's SQL type class, which a column operand shares. */
    readonly "~class": S;
    eq<O extends NonNullable<V> | ColumnOperand<S>>(operand: O): Comparison<V | OperandValue<O>>;
    ne<O extends NonNullable<V> | ColumnOperand<S>>(operand: O): Comparison<V | OperandValue<O>>;
    gt<O extends NonNullable<V> | ColumnOperand<S>>(operand: O): Comparison<V | OperandValue<O>>;
    gte<O extends NonNullable<V> | ColumnOperand<S>>(operand: O): Comparison<V | OperandValue<O>>;
    lt<O extends NonNullable<V> | ColumnOperand<S>>(operand: O): Comparison<V | OperandValue<O>>;
    lte<O extends NonNullable<V> | ColumnOperand<S>>(operand: O): Comparison<V | OperandValue<O>>;
  };

/** The SQL type class of each key of a row `R`. */
export type Classes<R> = { readonly [K in keyof R]: SqlClass };

/** Typed over the row and its classes, not its Table, so an error prints the row's keys. */
export type Refs<R, C extends Classes<R> = Classes<R>> = {
  readonly [K in keyof R & string]: ColumnRef<R[K], C[K]>;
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
export type Orderable = Ordering | SelectableColumn<unknown> | Expr;

const predicate: (render: () => Fragment) => BooleanExpr = expr;

/** The column each ref reads, so a template, `select`, `orderBy`, and `eq` can tell a ref from a value. */
const refEntries = new WeakMap<object, Side>();

/**
 * What every ref carries at run time; `Refs` hides the calls a column's class can't take, and
 * `~class` exists only in types.
 */
type AnyRef = Omit<ColumnRef<string | null, "text">, "~class"> & ArrayMatches<string[]>;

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
  const { key: name } = source;
  const column = () => columnSql(source);
  const side = { source, definition, sql: column };
  const compare = (operator: Fragment, operand: unknown) => {
    const other = entryOf(operand);
    const render =
      other === undefined
        ? () => sides(side, { kind: "value", value: operand })
        : columnSides(side, other);
    return predicate(() => {
      const [left, right] = render();
      return fragment`${left} ${operator} ${right}`;
    });
  };
  const matches = (value: readonly unknown[], negated: boolean) =>
    predicate(() => {
      const [left, list] = sides(side, { kind: "list", value });
      return negated ? fragment`${left} <> all(${list})` : fragment`${left} = any(${list})`;
    });
  const pattern = (operator: Fragment, value: string) =>
    predicate(() => {
      const [left, right] = sides(side, { kind: "pattern", value });
      return fragment`${left} ${operator} ${right}`;
    });
  const ref: AnyRef = {
    name,
    eq: (value) => compare(fragment`=`, value),
    ne: (value) => compare(fragment`<>`, value),
    gt: (value) => compare(fragment`>`, value),
    gte: (value) => compare(fragment`>=`, value),
    lt: (value) => compare(fragment`<`, value),
    lte: (value) => compare(fragment`<=`, value),
    in: (values) => matches(values, false),
    notIn: (values) => matches(values, true),
    includes: (value) =>
      predicate(() => {
        const [array, element] = sides(side, { kind: "element", value });
        return fragment`${element} = any(${array})`;
      }),
    like: (value) => pattern(fragment`like`, value),
    ilike: (value) => pattern(fragment`ilike`, value),
    ...sortable(() => qualifiedColumn(source)),
    isNull: () => expr(() => fragment`${column()} is null`),
    isNotNull: () => expr(() => fragment`${column()} is not null`),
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
export function refsOf<R, C extends Classes<R> = Classes<R>>(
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

// The tuple gives inline `sql.expr` a nullable context. Iterable checks narrower types across
// all operands. Keeping the full range a plain tuple lets errors name the offending argument.
type TermValues<V> = boolean | null extends V ? unknown : Iterable<Expr<V>>;
type BooleanTerms = [first: Expr<boolean | null>, ...rest: Expr<boolean | null>[]];

function combine<V>(separator: Fragment, terms: readonly BooleanExpr[]): Comparison<V> {
  return expr(() => {
    const inner = join(
      terms.map((term) => termOf(term)),
      separator,
    );
    return fragment`(${inner})`;
  });
}

export function and<V extends boolean | null>(
  ...terms: BooleanTerms & TermValues<V>
): Comparison<V> {
  return combine<V>(fragment` and `, terms);
}

export function or<V extends boolean | null>(
  ...terms: BooleanTerms & TermValues<V>
): Comparison<V> {
  return combine<V>(fragment` or `, terms);
}

export function not<V extends boolean | null>(
  ...terms: [term: Expr<boolean | null>] & TermValues<V>
): Comparison<V>;
export function not(term: BooleanExpr): BooleanExpr {
  return expr(() => fragment`not (${term["~expr"]()})`);
}

/** The column of key `key` as SQL names it, once `defineDatabase` mapped it. */
export function columnIdentifier(table: Table, key: string): Fragment {
  return identifier(table.columnNames[key] ?? key);
}
