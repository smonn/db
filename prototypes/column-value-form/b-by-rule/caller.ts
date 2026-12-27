// PROTOTYPE, never merged. What refs.ts and clauses.ts keep under variant B.
import { fragment, verbatim } from "../../../src/runtime/sql/index.ts";
import type { Caller } from "../statements.ts";
import { alone, assigned, columnSides, decoded, output, sides } from "./index.ts";

export const caller: Caller = {
  assign: (table, key, value) => assigned({ table, key }, value),
  assignColumn: (target, value, sql) => {
    columnSides({ source: target, sql }, { source: value, sql });
    return alone({ source: value, sql });
  },
  compare: (source, sql, operator, value) => {
    const [column, operand] = sides({ source, sql }, "value", value);
    return fragment`${column} ${verbatim(operator)} ${operand}`;
  },
  compareColumns: (left, leftSql, operator, right, rightSql) => {
    const [a, b] = columnSides({ source: left, sql: leftSql }, { source: right, sql: rightSql });
    return fragment`${a} ${verbatim(operator)} ${b}`;
  },
  matches: (source, sql, values, negated) => {
    const [column, list] = sides({ source, sql }, "list", values);
    return negated ? fragment`${column} <> all(${list})` : fragment`${column} = any(${list})`;
  },
  includes: (source, sql, value) => {
    const [column, element] = sides({ source, sql }, "element", value);
    return fragment`${element} = any(${column})`;
  },
  pattern: (source, sql, operator, pattern) => {
    const [column, operand] = sides({ source, sql }, "pattern", pattern);
    return fragment`${column} ${verbatim(operator)} ${operand}`;
  },
  isNull: (source, sql) => fragment`${alone({ source, sql })} is null`,
  sortKey: (source, sql) => alone({ source, sql }),
  output: (source, sql) => output({ source, sql }),
  decoder: (table, key) => (value) => decoded({ table, key }, value),
};
