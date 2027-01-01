import type { Domain, Enum, Table } from "../definition/index.ts";
import { quoteIdentifier } from "../internal/index.ts";
import { fragment, identifier, verbatim, type Fragment } from "../sql/index.ts";
import {
  arrayText,
  elementSqlType,
  isJsonType,
  isTextArray,
  type JsonReplacer,
  type Subject,
} from "./array-text.ts";
import { elementEncoder, mapElements } from "./codecs.ts";

/**
 * A join qualifies a column by alias. An upsert also needs the schema for the existing row.
 */
export type ColumnSource = {
  readonly table: Table;
  readonly key: string;
  readonly alias: string;
  readonly schema?: string | undefined;
};

type Column = Table["columns"][string];
type Source = Pick<ColumnSource, "table" | "key">;
type ComparedColumn = { readonly source: ColumnSource; readonly definition: Column };
export type Side = ComparedColumn & { readonly sql: () => Fragment };
type Sides = readonly [column: Fragment, operand: Fragment];
type Operand =
  | { readonly kind: "list"; readonly value: readonly unknown[] }
  | { readonly kind: "value" | "element" | "pattern"; readonly value: unknown };

function missingFromDatabase(table: Table, column: string, what: string): Error {
  const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
  return new Error(
    `Can't compare column ${quoteIdentifier(column)} of ${where}: its ${what} is not in the Database; roll it up beside the tables in a schema`,
  );
}

function domainName({ table, key }: Source, domain: Domain) {
  const named = table.domainNames.get(domain);
  if (named === undefined) throw missingFromDatabase(table, key, "domain");
  return named;
}

type Comparison = {
  readonly type: Domain | Enum | string | undefined;
  readonly cast?: { readonly domain: Domain; readonly base: Enum };
};

function arrayType(definition: Column): Domain | Enum | string {
  const { domainType, enumType } = definition.state;
  return domainType ?? enumType ?? elementSqlType(definition);
}

// Cast an enum domain to its enum for scalar operators and ANY. Whole arrays keep their exact type.
function comparison(definition: Column, element: boolean): Comparison {
  const { array, domainType, enumType } = definition.state;
  if (array !== element) return { type: array ? arrayType(definition) : enumType };
  if (domainType !== undefined && domainType.base.enumType !== undefined) {
    const base = domainType.base.enumType;
    return { type: base, cast: { domain: domainType, base } };
  }
  return { type: enumType };
}

function labelOf({ source: { table, alias, key } }: ComparedColumn): string {
  return `${quoteIdentifier(alias)}.${quoteIdentifier(table.columnNames[key] ?? key)}`;
}

export function assertComparable(left: ComparedColumn, right: ComparedColumn): void {
  const a = comparison(left.definition, false);
  const b = comparison(right.definition, false);
  if (left.definition.state.array === right.definition.state.array && a.type === b.type) return;
  throw new Error(
    `Can't compare ${labelOf(left)} with ${labelOf(right)}: Postgres compares an enum, a domain over one, or an array only with the identical type`,
  );
}

function comparedColumn({ source, definition, sql }: Side, element: boolean): Fragment {
  const { cast } = comparison(definition, element);
  if (cast === undefined) return sql();
  domainName(source, cast.domain);
  const named = source.table.enumNames.get(cast.base);
  if (named === undefined) throw missingFromDatabase(source.table, source.key, "enum");
  const suffix = definition.state.array ? fragment`[]` : fragment``;
  return fragment`${sql()}::${identifier(named.schema)}.${identifier(named.name)}${suffix}`;
}

// Reject the pair at construction, but defer qualification until the last join is known.
export function columnSides(left: Side, right: Side): () => Sides {
  assertComparable(left, right);
  return () => [comparedColumn(left, false), comparedColumn(right, false)];
}

function jsonFailure({ table, key }: Source, cause?: unknown): Error {
  const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
  return new Error(`Can't write column ${quoteIdentifier(key)} of ${where} as JSON`, { cause });
}

// A bare JS boolean or bigint gets typed as bool or int8 by postgres.js, so send JSON text.
function jsonText(source: Source, value: unknown, replacer?: JsonReplacer): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value, replacer);
  } catch (error) {
    throw jsonFailure(source, error);
  }
  if (text === undefined) throw jsonFailure(source);
  return text;
}

function scalarParam(
  subject: Subject,
  value: unknown,
  assignment: boolean,
  replacer?: JsonReplacer,
): Fragment {
  const { definition } = subject;
  const base = elementSqlType(definition);
  if (!isJsonType(base)) return fragment`${value}`;
  const type = verbatim(base);
  // #752: a domain comparison leaves undefined to the driver, while an assignment rejects it.
  if (value === undefined) {
    if (definition.state.domainType === undefined) return fragment`${null}::text::${type}`;
    if (!assignment) return fragment`${value}`;
  }
  const text = value === null ? null : jsonText(subject, value, replacer);
  return fragment`${text}::text::${type}`;
}

// Once postgres.js loads a domain, these serializers rewrite array text (boolean under infer).
function arrayParam(subject: Subject, value: unknown, assignment: boolean): Fragment {
  const { definition } = subject;
  const { domainType } = definition.state;
  if (domainType === undefined) return fragment`${value}`;
  const base = elementSqlType(definition);
  if (!isJsonType(base) && base !== "bytea" && base !== "boolean") return fragment`${value}`;
  if (assignment) return fragment`${value}::text::${verbatim(base)}[]`;
  // Compare as the exact array type so the indexed column stays bare.
  const named = domainName(subject, domainType);
  return fragment`${value}::text::${identifier(named.schema)}.${identifier(named.name)}[]`;
}

export function encodeValue(
  table: Table,
  key: string,
  value: unknown,
  replacer?: JsonReplacer,
): unknown {
  const definition = table.columns[key];
  if (definition === undefined || value === null || value === undefined) return value;
  const run = elementEncoder(table, key, definition);
  if (!definition.state.array) return run(value);
  const encoded = mapElements(value, run);
  return Array.isArray(encoded)
    ? arrayText({ table, key, definition }, encoded, replacer)
    : encoded;
}

function valueParam(
  { table, key }: Source,
  value: unknown,
  assignment: boolean,
  replacer?: JsonReplacer,
): Fragment {
  const definition = table.columns[key];
  if (definition === undefined) return fragment`${value}`;
  const subject = { table, key, definition };
  const encoded = encodeValue(table, key, value, replacer);
  return definition.state.array
    ? arrayParam(subject, encoded, assignment)
    : scalarParam(subject, encoded, assignment, replacer);
}

export function assignedParam(table: Table, key: string, value: unknown): Fragment {
  return valueParam({ table, key }, value, true);
}

export type ValueGuard = {
  /** Whether a value, or an item of an array at any depth, is a ref or an expression. */
  readonly holdsQuery: (value: unknown) => boolean;
  /** Checks a JSONB operand before a codec, which can copy a ref into plain data. */
  readonly document: (value: unknown) => void;
  /** Checks what `JSON.stringify` visits, including what `toJSON` and getters return. */
  readonly replacer: JsonReplacer;
};

function notAValue({ table, key }: Source): TypeError {
  const where = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
  return new TypeError(
    `Can't compare column ${quoteIdentifier(key)} of ${where} with a column or SQL expression as a value; compare a column directly, or use sql.expr`,
  );
}

function guardDocument({ source, definition }: Side, value: unknown, guard: ValueGuard): void {
  if (definition["~codec"] === undefined) return;
  try {
    guard.document(value);
  } catch (error) {
    throw jsonFailure(source, error);
  }
}

/** Copies each index after one read, so what `check` saw is what binds. A hole stays a hole. */
function copyItems(value: readonly unknown[], check: (item: unknown) => void): unknown[] {
  const copy: unknown[] = [];
  copy.length = value.length;
  // A subclass can override its own `forEach`.
  Array.prototype.forEach.call(value, (item: unknown, index) => {
    check(item);
    copy[index] = item;
  });
  return copy;
}

/** Refuses a ref or an expression, which would bind as data, before a codec or the driver reads it. */
function checkedOperand(side: Side, operand: Operand, guard: ValueGuard): Operand {
  const { source, definition } = side;
  const { kind, value } = operand;
  if (isJsonType(elementSqlType(definition))) {
    guardDocument(side, value, guard);
    return operand;
  }
  const check = (item: unknown) => {
    if (guard.holdsQuery(item)) throw notAValue(source);
  };
  const holdsItems = kind === "list" || (kind === "value" && definition.state.array);
  if (holdsItems && Array.isArray(value)) return { kind, value: copyItems(value, check) };
  check(value);
  return operand;
}

export function sides(side: Side, operand: Operand, guard: ValueGuard): Sides {
  const {
    source: { table, key },
    definition,
  } = side;
  const { replacer } = guard;
  const { kind, value } = checkedOperand(side, operand, guard);
  if (kind === "pattern") return [side.sql(), fragment`${value}`];
  const column = () => comparedColumn(side, kind === "element");
  if (kind === "value") return [column(), valueParam(side.source, value, false, replacer)];
  // #752: unlike a whole array, a list or single element passes even a JS null through the codec.
  const encode = elementEncoder(table, key, definition);
  if (kind === "list") {
    const left = column();
    const items = value.map((item) => encode(item));
    return [left, fragment`${arrayText({ table, key, definition }, items, replacer)}`];
  }
  const element = scalarParam({ table, key, definition }, encode(value), false, replacer);
  return [column(), element];
}

export function columnOutput({ table, key }: ColumnSource, sql: Fragment, alias: string): Fragment {
  const definition = table.columns[key];
  if (definition !== undefined && isTextArray(definition))
    return fragment`${sql}::text as ${identifier(alias)}`;
  return alias === (table.columnNames[key] ?? key) ? sql : fragment`${sql} as ${identifier(alias)}`;
}
