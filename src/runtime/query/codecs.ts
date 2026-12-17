import type { Enum, Table } from "../definition/index.ts";
import { formatArrayLiteral, quoteIdentifier } from "../internal/index.ts";
import type { DriverRow } from "../ports/index.ts";
import { fragment, identifier, type Fragment } from "../sql/index.ts";
import { elementSqlType, isTextArray, parseTextArray } from "./array-text.ts";
import { isPlainJsonb, isPlainJsonbArray, jsonbParam, jsonText } from "./json-params.ts";

type Column = Table["columns"][string];
type RuntimeCodec = NonNullable<Column["~codec"]>;

/** Turns a driver row into the row the query declared. */
export type Decode = (row: DriverRow) => DriverRow;

/** Kept apart from the Query, so the type carries no optional brand. */
const decoders = new WeakMap<object, Decode | undefined>();

/** Attaches the decoder the client runs on this query's rows; a query with none is returned as is. */
export function withDecoder<Q extends object>(query: Q, decode: Decode | undefined): Q {
  decoders.set(query, decode);
  return query;
}

export function decoderOf(query: object): Decode | undefined {
  return decoders.get(query);
}

function failure(table: Table, column: string, action: string, cause: unknown): Error {
  const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
  return new Error(
    `The codec of column ${quoteIdentifier(column)} of ${where} threw while ${action}`,
    { cause },
  );
}

/** Runs `step` on each element of a 1-D array; a NULL element skips it. */
function mapElements(value: unknown, step: (element: unknown) => unknown): unknown {
  if (!Array.isArray(value)) return step(value);
  return value.map((item: unknown) => (item === null || item === undefined ? item : step(item)));
}

/** Runs the column's codec on one value, or on one element of an array column. */
function elementEncoder(table: Table, column: string): (base: unknown) => unknown {
  const codec = table.columns[column]?.["~codec"];
  if (codec === undefined) return (base) => base;
  return (base) => {
    try {
      return codec.encode(base);
    } catch (error) {
      throw failure(table, column, "encoding a value", error);
    }
  };
}

function encode(table: Table, column: string, value: unknown): unknown {
  const definition = table.columns[column];
  if (definition === undefined) return value;
  const run = elementEncoder(table, column);
  return definition.state.array ? mapElements(value, run) : run(value);
}

const jsonTypes = new Set(["json", "jsonb"]);

function arrayWriteFailure(table: Table, column: string, cause: unknown): Error {
  const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
  return new Error(`Can't write the array in column ${quoteIdentifier(column)} of ${where}`, {
    cause,
  });
}

// Array text leaves no array for a driver to type by its first element, and Postgres types the
// param from the column it meets, as ADR-0023 asks. A json or jsonb element is one value, so it is
// written as JSON text first: a JS array in it must not read as another dimension.
function arrayText(
  table: Table,
  column: string,
  definition: Column,
  value: readonly unknown[],
): string {
  const json = jsonTypes.has(elementSqlType(definition));
  try {
    return formatArrayLiteral(
      json ? value.map((item) => (item === null ? null : JSON.stringify(item))) : value,
    );
  } catch (error) {
    throw arrayWriteFailure(table, column, error);
  }
}

/**
 * Runs the column's codec on a value headed for the driver, on each element of an array column,
 * then writes an array column's value as array text; NULL passes through. Use it for a
 * comparison operand; a value written to a column goes through `assignedParam`.
 */
export function encodeValue(table: Table, column: string, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const encoded = encode(table, column, value);
  const definition = table.columns[column];
  return definition?.state.array === true && Array.isArray(encoded)
    ? arrayText(table, column, definition, encoded)
    : encoded;
}

function isJsonDomain(definition: Column): boolean {
  return (
    !definition.state.array &&
    definition.state.domainType !== undefined &&
    jsonTypes.has(elementSqlType(definition))
  );
}

// postgres.js v4 writes a domain's param with its base type's serializer once it has loaded the
// domain, and as plain text before that. These bases' serializers rewrite text this layer has
// already written (boolean's only under `infer: true`), so such a param goes out as `text` and
// Postgres casts it.
function domainArrayCast(definition: Column): Fragment | undefined {
  const { array, domainType } = definition.state;
  if (!array || domainType === undefined) return undefined;
  const base = elementSqlType(definition);
  if (jsonTypes.has(base)) return fragment`jsonb[]`;
  if (base === "bytea") return fragment`bytea[]`;
  return base === "boolean" ? fragment`boolean[]` : undefined;
}

/**
 * The param for a value written to a column: insert values, update `set`, upsert `doUpdate`. A
 * param assigned to a domain column keeps the domain's OID, so a json or jsonb domain's value is
 * written as JSON here. A comparison's param takes the base type, which the driver serializes.
 * NULL takes the same casts, so the SQL text, which keys the driver's statement cache, doesn't
 * depend on which values are NULL.
 */
export function assignedParam(table: Table, column: string, value: unknown): Fragment {
  const encoded = encodeValue(table, column, value);
  const definition = table.columns[column];
  if (definition === undefined) return fragment`${encoded}`;
  if (isJsonDomain(definition)) {
    return fragment`${encoded === null ? null : jsonText(table, column, encoded)}::text::jsonb`;
  }
  if (isPlainJsonb(definition)) return jsonbParam(table, column, encoded);
  const cast = domainArrayCast(definition);
  return cast === undefined ? fragment`${encoded}` : fragment`${encoded}::text::${cast}`;
}

function enumOfDomain({ state }: Column): Enum | undefined {
  return state.array ? undefined : state.domainType?.base.enumType;
}

function missingFromDatabase(table: Table, column: string, what: string): Error {
  const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
  return new Error(
    `Can't compare column ${quoteIdentifier(column)} of ${where}: its ${what} is not in the Database; roll it up beside the tables in a schema`,
  );
}

/**
 * The param a comparison binds for `operand`. Arrays compare only with the identical type, so a
 * domain array's param is cast to the array of the domain, not of its base. Casting a domain array
 * column instead would keep Postgres from using an index on it.
 */
export function comparedParam(
  table: Table,
  column: string,
  definition: Column,
  operand: unknown,
): Fragment {
  if (isPlainJsonb(definition))
    return jsonbParam(table, column, encodeValue(table, column, operand));
  const param = fragment`${encodeValue(table, column, operand)}`;
  const { domainType } = definition.state;
  if (domainType === undefined || domainArrayCast(definition) === undefined) return param;
  const named = table.domainNames.get(domainType);
  if (named === undefined) throw missingFromDatabase(table, column, "domain");
  return fragment`${param}::text::${identifier(named.schema)}.${identifier(named.name)}[]`;
}

/**
 * The column as a comparison reads it. Postgres has no operator for a domain over an enum, not
 * even with itself, so the column is read as its enum. That is a relabel with no work to do, so the
 * planner still matches the column's index.
 */
export function comparedColumn(
  table: Table,
  column: string,
  definition: Column,
  sql: Fragment,
): Fragment {
  const { domainType } = definition.state;
  const enumType = enumOfDomain(definition);
  if (domainType === undefined || enumType === undefined) return sql;
  const domain = table.domainNames.get(domainType);
  if (domain === undefined) throw missingFromDatabase(table, column, "domain");
  const named = table.enumNames.get(enumType);
  if (named === undefined) throw missingFromDatabase(table, column, "enum");
  return fragment`${sql}::${identifier(named.schema)}.${identifier(named.name)}`;
}

function readArray(table: Table, column: string, definition: Column, value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return parseTextArray(definition, value);
  } catch (error) {
    const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
    throw new Error(`Can't read the array in column ${quoteIdentifier(column)} of ${where}`, {
      cause: error,
    });
  }
}

function decodeValue(
  table: Table,
  column: string,
  codec: RuntimeCodec,
): (value: unknown) => unknown {
  return (base) => {
    try {
      return codec.decode(base);
    } catch (error) {
      throw failure(table, column, "decoding a value", error);
    }
  };
}

/** What turns the driver's value for one output into the declared one; undefined when none does. */
function decoderOfColumn(table: Table, column: string): ((value: unknown) => unknown) | undefined {
  const definition = table.columns[column];
  if (definition === undefined) return undefined;
  const codec = definition["~codec"];
  const read = isTextArray(definition)
    ? (value: unknown) => readArray(table, column, definition, value)
    : (value: unknown) => value;
  if (codec === undefined) return isTextArray(definition) ? read : undefined;
  const run = decodeValue(table, column, codec);
  return definition.state.array
    ? (value) => mapElements(read(value), run)
    : (value) => run(read(value));
}

/**
 * Decodes the outputs that need it, matched by alias; undefined when none does. An enum or domain
 * array arrives as text (see `renderOutput`) and is read first, then its codec, if any, runs.
 */
export function decoderFor(
  table: Table,
  outputs: readonly (readonly [alias: string, column: string])[],
): Decode | undefined {
  const steps = outputs.flatMap(([alias, column]) => {
    const decode = decoderOfColumn(table, column);
    return decode === undefined ? [] : [{ alias, decode }];
  });
  if (steps.length === 0) return undefined;
  return (row) => {
    const next = { ...row };
    for (const { alias, decode } of steps) {
      const value = row[alias];
      if (value !== null && value !== undefined) next[alias] = decode(value);
    }
    return next;
  };
}

/** The value of `includes`: one element of an array column, through the codec that runs on each. */
function encodeElement(table: Table, column: string, value: unknown): unknown {
  return elementEncoder(table, column)(value);
}

/** The param `includes` binds: a jsonb array's element goes out as JSON, like any jsonb param. */
export function elementParam(
  table: Table,
  column: string,
  definition: Column,
  value: unknown,
): Fragment {
  const element = encodeElement(table, column, value);
  return isPlainJsonbArray(definition) ? jsonbParam(table, column, element) : fragment`${element}`;
}

/**
 * The list `in` and `notIn` match: each value through the column's codec, written as array text so
 * Postgres types the param from the column, even for an enum created after the connection opened.
 */
export function encodeList(
  table: Table,
  column: string,
  definition: Column,
  values: readonly unknown[],
): string {
  return arrayText(table, column, definition, values.map(elementEncoder(table, column)));
}
