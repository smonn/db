import type { Table } from "../definition/index.ts";
import { quoteIdentifier } from "../internal/index.ts";
import { fragment, identifier, join, type Fragment } from "../sql/index.ts";
import { decoderFor, withDecoder, type Decode } from "./codecs.ts";
import { columnsOf, isExpr, isOrdering, termOf, type Expr } from "./expr.ts";
import {
  columnSql,
  qualifiedColumn,
  refsOf,
  sourceOf,
  type Classes,
  type Orderable,
  type Refs,
  type Selected,
  type Selection,
} from "./refs.ts";
import { brand, type Query } from "./statement.ts";
import { assignedParam, columnOutput, type ColumnSource } from "./value-forms.ts";

/** An output reads a column or an Expr. */
export type Output = readonly [alias: string, source: ColumnSource | Expr];

export type Source = Pick<ColumnSource, "table" | "alias">;

export function columnLabel({ table, key, alias }: ColumnSource): string {
  return `${quoteIdentifier(alias)}.${quoteIdentifier(table.columnNames[key] ?? key)}`;
}

export function readColumns(value: unknown): readonly ColumnSource[] {
  if (isExpr(value) || isOrdering(value)) return columnsOf(value);
  const source = sourceOf(value);
  return source === undefined ? [] : [source];
}

export function assertVisible(sources: readonly Source[], value: unknown): void {
  for (const column of readColumns(value)) {
    if (!sources.some(({ table, alias }) => table === column.table && alias === column.alias)) {
      throw new Error(`Column ${columnLabel(column)} is not visible in this clause`);
    }
  }
}

/** Whether `row` gives a value for `name`; an undefined value stands for none. */
export function has(row: Record<string, unknown>, name: string): boolean {
  return Object.hasOwn(row, name) && row[name] !== undefined;
}

/** An Expr inlines and runs no codec; any other value binds through the column's codec. */
export function cellOf(table: Table, name: string, value: unknown): Fragment {
  return isExpr(value) ? termOf(value) : assignedParam(table, name, value);
}

/** Throws for a key that is no column of `table`. */
export function assertColumns(table: Table, keys: readonly string[]): void {
  for (const key of keys) {
    if (!Object.hasOwn(table.columns, key)) {
      throw new Error(`"${key}" is not a column of "${table.schema}"."${table.name}"`);
    }
  }
}

/** What renders one `orderBy` term; throws for a term that is no column, Expr, or ordering. */
export function sortKeyOf(term: Orderable, index: number): () => Fragment {
  if (isOrdering(term)) return () => term["~ordering"]();
  if (isExpr(term)) return () => term["~expr"]();
  const source = sourceOf(term);
  if (source === undefined) {
    throw new Error(`orderBy: term ${index + 1} is no column, Expr, or ordering`);
  }
  return () => qualifiedColumn(source);
}

/** The outputs of a `select` or `returning` callback's result, in its key order. */
export function outputsOf(
  clause: "select" | "returning",
  selection: Selection,
  sources: readonly Source[],
): Output[] {
  return Object.entries(selection).map(([alias, value]): Output => {
    assertVisible(sources, value);
    if (isExpr(value)) return [alias, value];
    const source = sourceOf(value);
    if (source === undefined) throw new Error(`${clause}: "${alias}" is no column or Expr`);
    return [alias, source];
  });
}

/** Decodes each column output through its own table's codecs; an Expr's value runs no codec. */
export function decodeOutputs(outputs: readonly Output[]): Decode | undefined {
  const byTable = new Map<Table, (readonly [alias: string, column: string])[]>();
  for (const [alias, source] of outputs) {
    if (isExpr(source)) continue;
    const columns = byTable.get(source.table);
    if (columns === undefined) byTable.set(source.table, [[alias, source.key]]);
    else columns.push([alias, source.key]);
  }
  const steps = [...byTable].flatMap(([table, columns]) => decoderFor(table, columns) ?? []);
  const [first, ...rest] = steps;
  if (first === undefined) return undefined;
  return (row) => rest.reduce((next, step) => step(next), first(row));
}

export function renderOutput([alias, source]: Output): Fragment {
  if (isExpr(source)) return fragment`${termOf(source)} as ${identifier(alias)}`;
  return columnOutput(source, columnSql(source), alias);
}

/** Appends `returning` to the statement `body` builds, and decodes each row the picked columns return. */
export function returning<R, C extends Classes<R>, S extends Selection>(
  table: Table,
  pick: (columns: Refs<R, C>) => S,
  body: () => Fragment,
): Query<Selected<S>> {
  const outputs = outputsOf("returning", pick(refsOf<R, C>(table)), [{ table, alias: table.name }]);
  if (outputs.length === 0) throw new Error("returning needs at least one column");
  return withDecoder(
    brand<Query<Selected<S>>>({
      toSql() {
        const list = join(
          outputs.map((output) => renderOutput(output)),
          fragment`, `,
        );
        return fragment`${body()} returning ${list}`.toSql();
      },
    }),
    decodeOutputs(outputs),
  );
}
