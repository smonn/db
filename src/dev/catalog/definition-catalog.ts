import {
  isDomain,
  isEnum,
  sqlDefinition,
  type Domain,
  type Enum,
  type Table,
} from "../../runtime/definition/index.ts";
import { catalogBuilder, quoted, type CatalogBuilder } from "./catalog.ts";
import { plainKeyColumns } from "./payloads.ts";
import { columnType, typeNamesOf, type TypeNames } from "./column-type.ts";
import { constraintNames, type ConstraintNames } from "./constraint-names.ts";
import { addDomain } from "./domains.ts";
import { labelsOf } from "./enums.ts";
import type { Catalog } from "./fact.ts";

/** The shape `defineDatabase` returns, loosened so any Definition fits. */
export type DefinitionTables = {
  readonly [schema: string]: { readonly [name: string]: Table | Enum | Domain };
};

/** The SQL names of the Definition's schemas, as `defineDatabase` mapped them. */
export function definitionSchemas(database: DefinitionTables): string[] {
  return Object.keys(sqlDefinition(database));
}

/** Reads the Definition by its SQL names, as `defineDatabase` mapped them. */
export function definitionCatalog(database: DefinitionTables): Catalog {
  const definition = sqlDefinition(database);
  const builder = catalogBuilder();
  const types: TypeNames = {
    enums: typeNamesOf(definition, isEnum, "defineEnum"),
    domains: typeNamesOf(definition, isDomain, "defineDomain"),
  };
  for (const [schema, entries] of Object.entries(definition)) {
    builder.schema(schema);
    const tables: Record<string, Table> = {};
    for (const [name, entry] of Object.entries(entries)) {
      if (isEnum(entry)) builder.enumType(schema, name, { labels: labelsOf(schema, name, entry) });
      else if (isDomain(entry)) addDomain(builder, { schema, name, names: types }, entry);
      else tables[name] = entry;
    }
    const names = constraintNames(schema, tables);
    for (const [table, tableDefinition] of Object.entries(tables)) {
      addDefinitionTable(builder, { schema, table, names, types }, tableDefinition);
    }
  }
  return builder.build();
}

type TableContext = {
  readonly schema: string;
  readonly table: string;
  readonly names: ConstraintNames;
  readonly types: TypeNames;
};

function addDefinitionTable(
  builder: CatalogBuilder,
  context: TableContext,
  { columns, primaryKey, primaryKeyName, uniques, indexes, foreignKeys, generations }: Table,
): void {
  const { schema, table, names } = context;
  builder.table(schema, table);
  const entries = Object.entries(columns);
  for (const entry of entries) addColumn(builder, context, entry, primaryKey.includes(entry[0]));
  addGenerations(builder, context, columns, generations);
  if (primaryKey.length > 0) {
    builder.primaryKey(schema, table, names.primaryKey(table, primaryKey, primaryKeyName), {
      columns: [...primaryKey],
    });
  }
  addUniques(builder, context, columns, uniques);
  addIndexes(builder, context, columns, indexes);
  for (const { name, columns: from, ...payload } of foreignKeys) {
    builder.foreignKey(schema, table, names.foreignKey(table, from, name), {
      columns: from,
      ...payload,
    });
  }
}

/** A column's `.unique()` calls come first, in column order, then the second callback's `unique`. */
function addUniques(
  builder: CatalogBuilder,
  { schema, table, names }: TableContext,
  columns: Table["columns"],
  uniques: Table["uniques"],
): void {
  for (const [column, { state }] of Object.entries(columns)) {
    if (state.unique) {
      const name = names.unique(table, [column], state.constraintName);
      builder.unique(schema, table, name, { columns: [column], nullsNotDistinct: false });
    }
  }
  for (const { name, columns: listed, nullsNotDistinct } of uniques) {
    builder.unique(schema, table, names.unique(table, listed, name), {
      columns: [...listed],
      nullsNotDistinct,
    });
  }
}

/** A column's `.index()` calls come first, in column order, then the second callback's `indexes`. */
function addIndexes(
  builder: CatalogBuilder,
  { schema, table, names }: TableContext,
  columns: Table["columns"],
  indexes: Table["indexes"],
): void {
  for (const [column, { state }] of Object.entries(columns)) {
    for (const { name, method } of state.indexes) {
      const key = { column, descending: false, nullsFirst: false };
      builder.index(schema, table, names.index(table, [column], name), {
        unique: false,
        method,
        keys: [key],
        include: [],
        where: undefined,
        nullsNotDistinct: false,
        reads: [column],
      });
    }
  }
  for (const { name, keys, include, expressionReads, ...payload } of indexes) {
    // An expression key demands a name, so a derived name only ever lists plain columns.
    const listed = plainKeyColumns(keys);
    builder.index(schema, table, names.index(table, listed, name), {
      ...payload,
      keys: [...keys],
      include: [...include],
      reads: columnsIn(columns, [...listed, ...include, ...expressionReads]),
    });
  }
}

/** The columns of `columns` that `named` holds, as `pg_depend` finds them. */
function columnsIn(columns: Table["columns"], named: readonly string[]): string[] {
  return Object.keys(columns).filter((column) => named.includes(column));
}

function addColumn(
  builder: CatalogBuilder,
  { schema, table, types }: TableContext,
  [column, { state }]: [string, Table["columns"][string]],
  inPrimaryKey: boolean,
): void {
  builder.column(schema, table, column, {
    type: columnType(state, types, `Column ${quoted([schema, table, column])}`),
    notNull: state.notNull || inPrimaryKey,
  });
  if (state.default !== undefined) {
    // introspect reads the real volatility from the Definition database.
    builder.columnDefault(schema, table, column, {
      expression: state.default,
      volatile: false,
    });
  }
  if (state.identity !== undefined) {
    builder.columnIdentity(schema, table, column, { generated: state.identity });
  }
}

/** `defineTable` gave every marked column its expression, which introspect deparses as Postgres does. */
function addGenerations(
  builder: CatalogBuilder,
  { schema, table }: TableContext,
  columns: Table["columns"],
  generations: Table["generations"],
): void {
  for (const [column, { state }] of Object.entries(columns)) {
    const generation = generations[column];
    // Stryker disable next-line ConditionalExpression: 1 survivor: unreachable, since `defineTable` refuses a marked column with no expression.
    if (state.generation === undefined || generation === undefined) continue;
    builder.columnGenerated(schema, table, column, {
      expression: generation.expression,
      storage: state.generation,
      reads: columnsIn(columns, generation.reads),
    });
  }
}
