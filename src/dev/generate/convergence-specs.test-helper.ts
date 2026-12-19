import * as fc from "fast-check";

export type ColumnSpec = {
  readonly name: string;
  /** A key of `SCALARS`, or the name of one of the Definition's enums. */
  readonly type: string;
  readonly array: boolean;
  readonly notNull: boolean;
  readonly default: string | undefined;
};

export type KeySpec = { readonly columns: readonly string[] };

export type TableSpec = {
  readonly name: string;
  readonly columns: readonly ColumnSpec[];
  readonly primaryKey: KeySpec | undefined;
  readonly uniques: readonly (KeySpec & { readonly nullsNotDistinct: boolean })[];
  readonly indexes: readonly (KeySpec & { readonly unique: boolean })[];
};

type EnumSpec = { readonly name: string; readonly labels: readonly string[] };

/** A Definition as plain data, so fast-check can print and shrink it. */
export type Spec = { readonly enums: readonly EnumSpec[]; readonly tables: readonly TableSpec[] };

// Each scalar type with the defaults a column of it may take. The name pools stay small, so the
// two Definitions of a pair often share a table, column, or enum.
const SCALARS: Readonly<Record<string, readonly string[]>> = {
  integer: ["0", "1"],
  bigint: ["0"],
  text: ["'x'", "''"],
  boolean: ["true", "false"],
};

export const isScalar = (type: string): boolean => Object.hasOwn(SCALARS, type);

const enumSpecs: fc.Arbitrary<EnumSpec[]> = fc.uniqueArray(
  fc.record({
    name: fc.constantFrom("e0", "e1"),
    labels: fc.uniqueArray(fc.constantFrom("x", "y", "z"), { minLength: 1, maxLength: 3 }),
  }),
  { selector: (spec) => spec.name, maxLength: 2 },
);

function defaultsOf(type: string, array: boolean, enums: readonly EnumSpec[]): readonly string[] {
  if (array) return ["'{}'"];
  const spec = enums.find((entry) => entry.name === type);
  if (spec !== undefined) return spec.labels.map((label) => `'${label}'`);
  return SCALARS[type]!;
}

function columnSpec(name: string, enums: readonly EnumSpec[]): fc.Arbitrary<ColumnSpec> {
  const types = [...Object.keys(SCALARS), ...enums.map((spec) => spec.name)];
  return fc
    .record({ type: fc.constantFrom(...types), array: fc.boolean(), notNull: fc.boolean() })
    .chain(({ type, array, notNull }) =>
      fc
        .option(fc.constantFrom(...defaultsOf(type, array, enums)), { nil: undefined })
        .map((value) => ({ name, type, array, notNull, default: value })),
    );
}

const joined = (key: KeySpec): string => key.columns.join("_");
const single = (key: KeySpec): boolean => key.columns.length === 1;
export const several = (key: KeySpec): boolean => key.columns.length > 1;

/** Up to two keys over `names`, no two over the same columns, so no two take one derived name. */
function keys<T extends KeySpec>(
  names: readonly string[],
  key: (columns: fc.Arbitrary<string[]>) => fc.Arbitrary<T>,
): fc.Arbitrary<T[]> {
  return fc.uniqueArray(key(fc.shuffledSubarray([...names], { minLength: 1 })), {
    selector: joined,
    maxLength: 2,
  });
}

/** Drops the key combinations no Definition can declare. */
function expressible(table: TableSpec): TableSpec {
  const primaryKey = table.primaryKey === undefined ? undefined : joined(table.primaryKey);
  return {
    ...table,
    uniques: table.uniques
      // A column takes `.primaryKey()` or `.unique()`, not both.
      .filter((unique) => !single(unique) || joined(unique) !== primaryKey)
      // Only a `unique` entry, over two columns or more, takes NULLS NOT DISTINCT.
      .map(({ columns, nullsNotDistinct }) => ({
        columns,
        nullsNotDistinct: nullsNotDistinct && columns.length > 1,
      })),
  };
}

const primaryKeys = (names: readonly string[]): fc.Arbitrary<KeySpec | undefined> =>
  fc.option(
    fc
      .shuffledSubarray([...names], { minLength: 1, maxLength: Math.min(2, names.length) })
      .map((columns) => ({ columns })),
    { nil: undefined },
  );

const uniques = (names: readonly string[]): fc.Arbitrary<TableSpec["uniques"]> =>
  keys(names, (columns) => fc.record({ columns, nullsNotDistinct: fc.boolean() }));

const indexes = (names: readonly string[]): fc.Arbitrary<TableSpec["indexes"]> =>
  keys(names, (columns) => fc.record({ columns, unique: fc.boolean() }));

function tableSpec(name: string, enums: readonly EnumSpec[]): fc.Arbitrary<TableSpec> {
  return fc
    .uniqueArray(fc.constantFrom("a", "b", "c"), { minLength: 1, maxLength: 3 })
    .chain((names) =>
      fc.record({
        name: fc.constant(name),
        columns: fc.tuple(...names.map((column) => columnSpec(column, enums))),
        primaryKey: primaryKeys(names),
        uniques: uniques(names),
        indexes: indexes(names),
      }),
    )
    .map((table) => expressible(table));
}

const TABLES = ["t0", "t1"];

const specs: fc.Arbitrary<Spec> = enumSpecs.chain((enums) =>
  fc
    .uniqueArray(fc.constantFrom(...TABLES), { maxLength: 2 })
    .chain((names) => fc.tuple(...names.map((name) => tableSpec(name, enums))))
    .map((tables) => ({ enums, tables })),
);

const keepOr = <T>(value: T, fresh: fc.Arbitrary<T>): fc.Arbitrary<T> =>
  fc.oneof(fc.constant(value), fresh);

/** A kept column whose enum or default label `enums` lost falls back to text, or loses the default. */
function fitted(column: ColumnSpec, enums: readonly EnumSpec[]): ColumnSpec {
  if (isScalar(column.type)) return column;
  const labels = enums.find((spec) => spec.name === column.type)?.labels;
  if (labels === undefined) return { ...column, type: "text", default: undefined };
  return column.default === undefined || labels.some((label) => `'${label}'` === column.default)
    ? column
    : { ...column, default: undefined };
}

/** `column` kept, with one attribute changed, or drawn again. */
function columnVariant(column: ColumnSpec, enums: readonly EnumSpec[]): fc.Arbitrary<ColumnSpec> {
  const kept = fitted(column, enums);
  const defaults = defaultsOf(kept.type, kept.array, enums);
  return fc.oneof(
    fc.constant(kept),
    fc.constant({ ...kept, notNull: !kept.notNull }),
    fc
      .option(fc.constantFrom(...defaults), { nil: undefined })
      .map((value) => Object.assign({}, kept, { default: value })),
    columnSpec(kept.name, enums),
  );
}

/** The keys of `table` that read only `columns`, as Postgres keeps them when a column drops. */
function within<T extends KeySpec>(entries: readonly T[], columns: readonly string[]): T[] {
  return entries.filter((key) => key.columns.every((name) => columns.includes(name)));
}

/** `table` with each column kept, changed, or dropped, and each kind of key kept or drawn again. */
function variant(table: TableSpec, enums: readonly EnumSpec[]): fc.Arbitrary<TableSpec> {
  const names = table.columns.map((column) => column.name);
  return fc
    .record({
      name: fc.constant(table.name),
      columns: fc
        .tuple(...table.columns.map((column) => columnVariant(column, enums)))
        .chain((columns) => fc.subarray(columns, { minLength: 1 })),
      primaryKey: keepOr(table.primaryKey, primaryKeys(names)),
      uniques: keepOr(table.uniques, uniques(names)),
      indexes: keepOr(table.indexes, indexes(names)),
    })
    .map((next) => {
      const kept = next.columns.map((column) => column.name);
      const [primaryKey] = within(next.primaryKey === undefined ? [] : [next.primaryKey], kept);
      return expressible({
        ...next,
        primaryKey,
        uniques: within(next.uniques, kept),
        indexes: within(next.indexes, kept),
      });
    });
}

/** `from` with a few parts changed, so the pair shares most of its tables, columns, and enums. */
function near(from: Spec): fc.Arbitrary<Spec> {
  return keepOr(from.enums, enumSpecs).chain((enums) =>
    fc
      .tuple(
        ...TABLES.map((name) => {
          const table = from.tables.find((entry) => entry.name === name);
          const fresh = fc.option(tableSpec(name, enums), { nil: undefined });
          return table === undefined ? fresh : fc.oneof(variant(table, enums), fresh);
        }),
      )
      .map((tables) => ({ enums, tables: tables.filter((table) => table !== undefined) })),
  );
}

/** Two Definitions, drawn apart or the second near the first: generate migrates from one to the other. */
export const pairs: fc.Arbitrary<[Spec, Spec]> = fc.oneof(
  fc.tuple(specs, specs),
  specs.chain((from) => near(from).map((to): [Spec, Spec] => [from, to])),
);
