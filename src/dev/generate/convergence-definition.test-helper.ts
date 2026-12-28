import {
  defineDatabase,
  defineDomain,
  defineEnum,
  defineTable,
  type Column,
  type ColumnFactories,
  type Domain,
  type Enum,
  type TableDefinition,
} from "../../runtime/definition/index.ts";
import type { DefinitionTables } from "../catalog/index.ts";
import {
  several,
  type ColumnSpec,
  type KeySpec,
  type Spec,
  type TableSpec,
} from "./convergence-specs.test-helper.ts";

/**
 * A column as a spec builds it: every modifier a spec uses, with the type flags that tell each
 * call apart widened, since a spec picks its columns at run time.
 */
type LooseColumn = Pick<Column<unknown>, "state" | "~codec"> & {
  readonly "~types": {
    readonly value: unknown;
    readonly notNull: boolean;
    readonly generated: boolean;
    readonly generatedAs: boolean;
    readonly primaryKey: boolean;
    readonly key: boolean;
  };
  array(): unknown;
  notNull(): unknown;
  default(expression: string): unknown;
  primaryKey(): unknown;
  unique(): unknown;
  renamedFrom(oldName: string): unknown;
};

// "~types" exists only in types, so the check reads what a column holds at run time.
function isLoose(value: unknown): value is LooseColumn {
  return typeof value === "object" && value !== null && "state" in value && "notNull" in value;
}

function loose(value: unknown): LooseColumn {
  if (!isLoose(value)) throw new TypeError("expected a column");
  return value;
}

const SCALARS: Readonly<Record<string, (c: ColumnFactories) => LooseColumn>> = {
  integer: (c) => loose(c.integer()),
  bigint: (c) => loose(c.bigint()),
  text: (c) => loose(c.text()),
  boolean: (c) => loose(c.boolean()),
};

type Types = {
  readonly enums: ReadonlyMap<string, Enum>;
  readonly domains: ReadonlyMap<string, Domain>;
};

/** `renamedFrom` as the options of `defineEnum`, `defineDomain`, and `defineTable` take it. */
const marker = ({ renamedFrom }: { readonly renamedFrom?: string }) =>
  renamedFrom === undefined ? {} : { renamedFrom };

const onlyOn = (key: KeySpec | undefined, column: string): boolean =>
  key?.columns.length === 1 && key.columns[0] === column;

function typed(c: ColumnFactories, spec: ColumnSpec, types: Types): LooseColumn {
  const column = scalarOrNamed(c, spec.type, types);
  return spec.array ? loose(column.array()) : column;
}

function scalarOrNamed(c: ColumnFactories, type: string, types: Types): LooseColumn {
  const enumType = types.enums.get(type);
  if (enumType !== undefined) return loose(c.enum(enumType));
  const domain = types.domains.get(type);
  return domain === undefined ? SCALARS[type]!(c) : loose(c.domain(domain));
}

function columnOf(
  c: ColumnFactories,
  spec: ColumnSpec,
  table: TableSpec,
  types: Types,
): LooseColumn {
  let column = typed(c, spec, types);
  if (spec.renamedFrom !== undefined) column = loose(column.renamedFrom(spec.renamedFrom));
  if (spec.notNull) column = loose(column.notNull());
  if (spec.default !== undefined) column = loose(column.default(spec.default));
  if (onlyOn(table.primaryKey, spec.name)) return loose(column.primaryKey());
  return table.uniques.some((unique) => onlyOn(unique, spec.name))
    ? loose(column.unique())
    : column;
}

/** A key's columns as the tuple the second callback takes: one or more, or two or more. */
function tupleOf<R>(refs: readonly (R | undefined)[]): readonly [R, ...R[]] {
  const [first, ...rest] = refs.filter((ref) => ref !== undefined);
  if (first === undefined) throw new TypeError("a key needs a column");
  return [first, ...rest];
}

function pairOf<R>(refs: readonly (R | undefined)[]): readonly [R, R, ...R[]] {
  const [first, second, ...rest] = tupleOf(refs);
  if (second === undefined) throw new TypeError("a composite key needs two columns");
  return [first, second, ...rest];
}

function tableOf(spec: TableSpec, types: Types): TableDefinition {
  return defineTable(
    (c) =>
      Object.fromEntries(
        spec.columns.map((column) => [column.name, columnOf(c, column, spec, types)]),
      ),
    (t) => {
      const refs = (key: KeySpec) => key.columns.map((name) => t[name]);
      const { primaryKey } = spec;
      return {
        ...marker(spec),
        ...(primaryKey !== undefined && several(primaryKey)
          ? { primaryKey: pairOf(refs(primaryKey)) }
          : {}),
        unique: spec.uniques
          .filter((unique) => several(unique))
          .map((unique) => ({
            columns: pairOf(refs(unique)),
            nullsNotDistinct: unique.nullsNotDistinct,
          })),
        indexes: spec.indexes.map((index) => ({
          columns: tupleOf(refs(index)),
          unique: index.unique,
        })),
      };
    },
  );
}

// A schema mixing enums and tables types each entry as their union, which `Database` doesn't map
// to a table, so the check reads the object `defineDatabase` returns.
function isDefinitionTables(value: unknown): value is DefinitionTables {
  return typeof value === "object" && value !== null && "public" in value;
}

function domainOf(spec: Spec["domains"][number]): Domain {
  return spec.base === "integer"
    ? defineDomain((c) => c.integer(), marker(spec))
    : defineDomain((c) => c.text(), marker(spec));
}

export function definitionOf(spec: Spec): DefinitionTables {
  const enums = new Map(
    spec.enums.map((entry) => [entry.name, defineEnum(entry.labels, marker(entry))]),
  );
  const domains = new Map(spec.domains.map((entry) => [entry.name, domainOf(entry)]));
  const entries: [string, Domain | Enum | TableDefinition][] = [
    ...enums,
    ...domains,
    ...spec.tables.map((table): [string, TableDefinition] => [
      table.name,
      tableOf(table, { enums, domains }),
    ]),
  ];
  const database: unknown = defineDatabase({ public: Object.fromEntries(entries) });
  if (!isDefinitionTables(database)) throw new TypeError("expected a Definition");
  return database;
}
