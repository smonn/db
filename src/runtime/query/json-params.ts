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

export function isPlainJsonbArray(definition: Table["columns"][string]): boolean {
  return (
    definition.state.array &&
    definition.state.domainType === undefined &&
    elementSqlType(definition) === "jsonb"
  );
}

// postgres.js types a bare JS boolean or bigint param as bool or int8, which no jsonb column takes,
// so a value goes out as JSON text and Postgres casts it.
export function jsonText(table: Table, column: string, value: unknown): string {
  const failure = (cause?: unknown): Error => {
    const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
    return new Error(`Can't write column ${quoteIdentifier(column)} of ${where} as JSON`, {
      cause,
    });
  };
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (error) {
    throw failure(error);
  }
  // A top-level function or symbol has no JSON form, and stringify answers undefined.
  if (text === undefined) throw failure();
  return text;
}

export function jsonbParam(table: Table, column: string, value: unknown): Fragment {
  const text = value === null || value === undefined ? null : jsonText(table, column, value);
  return fragment`${text}::text::jsonb`;
}
