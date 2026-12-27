// PROTOTYPE, never merged. What refs.ts and clauses.ts keep under variant A.
import type { Caller } from "../statements.ts";
import { valueForm } from "./index.ts";

const at = (table: Parameters<Caller["assign"]>[0], key: string) => ({
  table,
  key,
  alias: table.name,
});

export const caller: Caller = {
  assign: (table, key, value) => valueForm(at(table, key)).assign(value),
  assignColumn: (target, value, sql) => valueForm(target).assignColumn(value, sql),
  compare: (column, sql, operator, value) => valueForm(column).compare(sql, operator, value),
  compareColumns: (left, leftSql, operator, right, rightSql) =>
    valueForm(left).compareColumn(leftSql, operator, right, rightSql),
  matches: (column, sql, values, negated) =>
    negated ? valueForm(column).notIn(sql, values) : valueForm(column).in(sql, values),
  includes: (column, sql, value) => valueForm(column).includes(sql, value),
  pattern: (column, sql, operator, pattern) => valueForm(column).pattern(sql, operator, pattern),
  isNull: (column, sql) => valueForm(column).isNull(sql),
  sortKey: (column, sql) => valueForm(column).orderBy(sql),
  output: (column, sql) => valueForm(column).output(sql),
  decoder: (table, key) => valueForm(at(table, key)).decode,
};
