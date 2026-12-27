// PROTOTYPE, never merged. Variant A's interface: one form per column, one member per use.
import type { ColumnSource } from "../../../src/runtime/query/refs.ts";
import { fragment, verbatim, type Fragment } from "../../../src/runtime/sql/index.ts";
import { labelOf, notComparable, subjectOf } from "../shared.ts";
import { classify, isArrayKind } from "./classify.ts";
import { arrays, scalars, type ArrayForms, type ScalarForms } from "./forms.ts";

export type Comparison = "=" | "<>" | "<" | "<=" | ">" | ">=";

/** Each member takes the column as the statement names it, and returns whole SQL. */
export type ValueForm = {
  /** A value written to the column: insert values, update `set`, upsert `doUpdate`. */
  assign(value: unknown): Fragment;
  /** Another column written to this one; throws for a pair Postgres can't compare. */
  assignColumn(other: ColumnSource, otherSql: Fragment): Fragment;
  compare(column: Fragment, operator: Comparison, value: unknown): Fragment;
  /** Throws for a pair Postgres can't compare. */
  compareColumn(
    column: Fragment,
    operator: Comparison,
    other: ColumnSource,
    otherSql: Fragment,
  ): Fragment;
  in(column: Fragment, values: readonly unknown[]): Fragment;
  notIn(column: Fragment, values: readonly unknown[]): Fragment;
  includes(column: Fragment, element: unknown): Fragment;
  pattern(column: Fragment, operator: "like" | "ilike", pattern: string): Fragment;
  isNull(column: Fragment): Fragment;
  isNotNull(column: Fragment): Fragment;
  orderBy(column: Fragment): Fragment;
  /** `decode` reads what `output` selects, so a statement that uses one needs the other. */
  output(column: Fragment): Fragment;
  decode(value: unknown): unknown;
};

function rowOf(source: Pick<ColumnSource, "table" | "key">) {
  const subject = subjectOf(source);
  const kind = classify(subject);
  const scalar: ScalarForms | undefined = isArrayKind(kind) ? undefined : scalars[kind];
  const array: ArrayForms | undefined = isArrayKind(kind) ? arrays[kind] : undefined;
  const forms = scalar ?? array;
  if (forms === undefined) throw new Error(`No forms for ${kind}`);
  /** `ColumnRef` offers a scalar's uses to no array and the reverse, so only plain JavaScript gets here. */
  const offered = <F>(form: F | undefined, use: string): F => {
    if (form === undefined) throw new Error(`Column "${source.key}" takes no ${use}`);
    return form;
  };
  return { subject, forms, scalar, array, offered };
}

export function valueForm(source: ColumnSource): ValueForm {
  const { subject, forms, scalar, array, offered } = rowOf(source);
  const checked = (other: ColumnSource) => {
    const right = rowOf(other);
    const [mine, theirs] = [
      forms.compareColumn[1](subject),
      right.forms.compareColumn[1](right.subject),
    ];
    const shape = (array === undefined) === (right.array === undefined);
    if (mine !== theirs || !shape) throw notComparable([labelOf(source), labelOf(other)]);
    return right;
  };
  const matches = (column: Fragment, operator: Fragment, values: readonly unknown[]) => {
    const [read, write] = offered(scalar?.in, "in");
    return fragment`${read(subject, column)} ${operator}(${write(subject, values)})`;
  };
  return {
    assign: (value) => forms.assign(subject, value),
    assignColumn: (other, otherSql) => {
      checked(other);
      return otherSql;
    },
    compare: (column, operator, value) => {
      const [read, write] = forms.compare;
      return fragment`${read(subject, column)} ${verbatim(operator)} ${write(subject, value)}`;
    },
    compareColumn: (column, operator, other, otherSql) => {
      const right = checked(other);
      const [read] = forms.compareColumn;
      return fragment`${read(subject, column)} ${verbatim(operator)} ${right.forms.compareColumn[0](right.subject, otherSql)}`;
    },
    in: (column, values) => matches(column, fragment`= any`, values),
    notIn: (column, values) => matches(column, fragment`<> all`, values),
    includes: (column, element) => {
      const [read, write] = offered(array?.includes, "includes");
      return fragment`${write(subject, element)} = any(${read(subject, column)})`;
    },
    pattern: (column, operator, pattern) => {
      const [read, write] = offered(scalar?.pattern, operator);
      return fragment`${read(subject, column)} ${verbatim(operator)} ${write(subject, pattern)}`;
    },
    isNull: (column) => fragment`${forms.isNull(subject, column)} is null`,
    isNotNull: (column) => fragment`${forms.isNull(subject, column)} is not null`,
    orderBy: (column) => forms.orderBy(subject, column),
    output: (column) => forms.output[0](subject, column),
    decode: (value) => forms.output[1](subject, value),
  };
}
