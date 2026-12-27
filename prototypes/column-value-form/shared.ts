// PROTOTYPE, never merged. What both variants need whichever way they are organized: the errors,
// JSON text, and how an element reads back. Moved from codecs.ts, json-params.ts, and array-text.ts.
import type { Table } from "../../src/runtime/definition/index.ts";
import {
  formatArrayLiteral,
  parseArrayLiteral,
  parseBytea,
  parseDate,
  parseTimestamp,
  quoteIdentifier,
} from "../../src/runtime/internal/index.ts";
import { fragment, identifier, type Fragment } from "../../src/runtime/sql/index.ts";

export type Definition = Table["columns"][string];
/** A column where it is declared, which is what its forms and its errors need. */
export type Subject = {
  readonly table: Table;
  readonly key: string;
  readonly definition: Definition;
};

export function subjectOf({
  table,
  key,
}: {
  readonly table: Table;
  readonly key: string;
}): Subject {
  const definition = table.columns[key];
  if (definition === undefined)
    throw new Error(`"${key}" is not a column of "${table.schema}"."${table.name}"`);
  return { table, key, definition };
}

const tableName = ({ table }: Subject): string =>
  `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;

/** The SQL type a column's elements are written as: its own, or its domain's base; empty for an enum. */
export function elementSqlType({ definition }: Subject): string {
  const { sqlType, domainType } = definition.state;
  return (domainType === undefined ? sqlType : domainType.base.sqlType).replace(/\(.*/u, "");
}

/** The SQL name of the column's domain, or of the enum it holds, bare or under that domain. */
export function namedType({ table, key, definition }: Subject, what: "domain" | "enum"): Fragment {
  const { domainType, enumType = domainType?.base.enumType } = definition.state;
  const name =
    what === "domain"
      ? domainType && table.domainNames.get(domainType)
      : enumType && table.enumNames.get(enumType);
  if (name === undefined) {
    throw new Error(
      `Can't compare column ${quoteIdentifier(key)} of ${tableName({ table, key, definition })}: its ${what} is not in the Database; roll it up beside the tables in a schema`,
    );
  }
  return fragment`${identifier(name.schema)}.${identifier(name.name)}`;
}

function runCodec(subject: Subject, action: string, step: () => unknown): unknown {
  try {
    return step();
  } catch (cause) {
    throw new Error(
      `The codec of column ${quoteIdentifier(subject.key)} of ${tableName(subject)} threw while ${action} a value`,
      { cause },
    );
  }
}

const isNull = (value: unknown): value is null | undefined => value === null || value === undefined;

/** One value through the column's Codec, which never sees NULL. */
export function encode(subject: Subject, value: unknown): unknown {
  const codec = subject.definition["~codec"];
  if (codec === undefined || isNull(value)) return value;
  return runCodec(subject, "encoding", () => codec.encode(value));
}

export function decode(subject: Subject, value: unknown): unknown {
  const codec = subject.definition["~codec"];
  if (codec === undefined || isNull(value)) return value;
  return runCodec(subject, "decoding", () => codec.decode(value));
}

export function jsonText(subject: Subject, value: unknown): string {
  let cause: unknown;
  try {
    const text: string | undefined = JSON.stringify(value);
    // A top-level undefined, function, or symbol has no JSON form, and stringify answers undefined.
    if (text !== undefined) return text;
  } catch (error) {
    cause = error;
  }
  throw new Error(
    `Can't write column ${quoteIdentifier(subject.key)} of ${tableName(subject)} as JSON`,
    {
      cause,
    },
  );
}

/** Array text of base values, which Postgres types from the column it meets (ADR-0023). */
export function arrayText(subject: Subject, elements: readonly unknown[]): string {
  try {
    return formatArrayLiteral(elements);
  } catch (cause) {
    throw new Error(
      `Can't write the array in column ${quoteIdentifier(subject.key)} of ${tableName(subject)}`,
      {
        cause,
      },
    );
  }
}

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
  json: (text): unknown => JSON.parse(text),
  jsonb: (text): unknown => JSON.parse(text),
  bytea: parseBytea,
};

/** Reads the array text of an enum or domain array column; a driver may hand over an array it read. */
export function readArrayText(subject: Subject, value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return parseArrayLiteral(value, parsers[elementSqlType(subject)] ?? ((text) => text));
  } catch (cause) {
    throw new Error(
      `Can't read the array in column ${quoteIdentifier(subject.key)} of ${tableName(subject)}`,
      {
        cause,
      },
    );
  }
}

export function notComparable(sides: readonly [left: string, right: string]): Error {
  return new Error(
    `Can't compare ${sides[0]} with ${sides[1]}: Postgres compares an enum, a domain over one, or an array only with the identical type`,
  );
}

/** A column as an error names it: under its alias in the statement. */
export function labelOf({
  table,
  key,
  alias,
}: {
  table: Table;
  key: string;
  alias: string;
}): string {
  return `${quoteIdentifier(alias)}.${quoteIdentifier(table.columnNames[key] ?? key)}`;
}
