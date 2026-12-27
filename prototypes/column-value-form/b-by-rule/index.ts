// PROTOTYPE, never merged. Variant B's interface: both sides of an operator, from one call.
import type { ColumnSource } from "../../../src/runtime/query/refs.ts";
import type { Fragment } from "../../../src/runtime/sql/index.ts";
import { labelOf, notComparable, subjectOf } from "../shared.ts";
import { decodeOutput, operandSql, outputSql, seenBy, type Meets } from "./rules.ts";

type Side = { readonly source: ColumnSource; readonly sql: Fragment };
/** The SQL on each side of an operator, which the caller writes between them. */
type Sides = readonly [column: Fragment, operand: Fragment];

/** A value written to the column: insert values, update `set`, upsert `doUpdate`. */
export function assigned(source: Pick<ColumnSource, "table" | "key">, value: unknown): Fragment {
  return operandSql(subjectOf(source), "assignment", value);
}

/** The column and the operand it meets: `value` for `=`, `list` for `= any($1)`, `element` for `$1 = any(column)`. */
export function sides({ source, sql }: Side, meets: Meets, operand: unknown): Sides {
  const subject = subjectOf(source);
  return [seenBy(subject, meets).relabel(sql), operandSql(subject, meets, operand)];
}

/** Two columns that meet; throws for a pair Postgres can't compare. */
export function columnSides(left: Side, right: Side): Sides {
  const subjects = [subjectOf(left.source), subjectOf(right.source)] as const;
  const [a, b] = [seenBy(subjects[0], "value"), seenBy(subjects[1], "value")];
  const [one, other] = subjects.map(({ definition }) => definition.state.array);
  if (a.type !== b.type || one !== other)
    throw notComparable([labelOf(left.source), labelOf(right.source)]);
  return [a.relabel(left.sql), b.relabel(right.sql)];
}

/** The column where no operator resolves on its type: `is null`, `order by`, the value of an assignment. */
export function alone({ sql }: Side): Fragment {
  return sql;
}

/** The column as an output selects it, which `decoded` reads. */
export function output({ source, sql }: Side): Fragment {
  return outputSql(subjectOf(source), sql);
}

export function decoded(source: Pick<ColumnSource, "table" | "key">, value: unknown): unknown {
  return decodeOutput(subjectOf(source), value);
}
