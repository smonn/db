import type { Table } from "../definition/index.ts";
import { quoteIdentifier } from "../internal/index.ts";
import { fragment, type Fragment } from "../sql/index.ts";
import { elementSqlType } from "./array-text.ts";

export function isPlainJsonb(definition: Table["columns"][string]): boolean {
  return (
    !definition.state.array &&
    definition.state.domainType === undefined &&
    elementSqlType(definition) === "jsonb"
  );
}

// postgres.js types a bare JS boolean or bigint param as bool or int8, which no jsonb column takes,
// so a value goes out as JSON text and Postgres casts it.
export function jsonText(table: Table, column: string, value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch (error) {
    const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
    throw new Error(`Can't write column ${quoteIdentifier(column)} of ${where} as JSON`, {
      cause: error,
    });
  }
}

export function jsonbParam(table: Table, column: string, value: unknown): Fragment {
  const text = value === null || value === undefined ? null : jsonText(table, column, value);
  return fragment`${text}::text::jsonb`;
}
