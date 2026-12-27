import type { Table } from "../definition/index.ts";
import {
  formatArrayLiteral,
  parseArrayLiteral,
  parseBytea,
  parseDate,
  parseTimestamp,
  quoteIdentifier,
  type ArrayValue,
} from "../internal/index.ts";

type Column = Table["columns"][string];

/** The SQL type a column's elements are written as: its own, or its domain's base. */
export function elementSqlType(column: Column): string {
  const { sqlType, domainType } = column.state;
  return (domainType === undefined ? sqlType : domainType.base.sqlType).replace(/\(.*/u, "");
}

function arrayWriteFailure(table: Table, column: string, cause: unknown): Error {
  const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
  return new Error(`Can't write the array in column ${quoteIdentifier(column)} of ${where}`, {
    cause,
  });
}

// Postgres infers the array type from the column (ADR-0023). Stringify jsonb elements first
// so a nested JS array stays one element.
export function arrayText(
  table: Table,
  column: string,
  definition: Column,
  value: readonly unknown[],
): string {
  const jsonb = elementSqlType(definition) === "jsonb";
  try {
    return formatArrayLiteral(
      jsonb ? value.map((item) => (item === null ? null : JSON.stringify(item))) : value,
    );
  } catch (error) {
    throw arrayWriteFailure(table, column, error);
  }
}

const asText = (text: string): string => text;

const parsers: Readonly<Record<string, (text: string) => unknown>> = {
  smallint: Number,
  integer: Number,
  real: Number,
  "double precision": Number,
  bigint: BigInt,
  boolean: (text) => text === "t",
  date: parseDate,
  timestamp: parseTimestamp,
  timestamptz: parseTimestamp,
  jsonb: (text): unknown => JSON.parse(text),
  bytea: parseBytea,
};

/**
 * Whether the builder reads this column as array text: an enum or domain array, whose type
 * the driver may not know (ADR-0023). An enum label and a text-like base stay text.
 */
export function isTextArray(column: Column): boolean {
  const { array, enumType, domainType } = column.state;
  return array && (enumType !== undefined || domainType !== undefined);
}

/** Reads one element of this column's array, from the text Postgres wrote. */
function parseElement(column: Column): (text: string) => unknown {
  return parsers[elementSqlType(column)] ?? asText;
}

/** Reads the array text of an enum or domain array column, a NULL element as `null`. */
export function parseTextArray(column: Column, text: string): ArrayValue<unknown> {
  return parseArrayLiteral(text, parseElement(column));
}
