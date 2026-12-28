import * as fc from "fast-check";

/** `renamedFrom` is the name the other Definition of the pair holds, as a Definition declares it. */
type Named = { readonly name: string; readonly renamedFrom?: string };

export type ColumnSpec = Named & {
  /** A key of `SCALARS`, or the name of one of the Definition's enums or domains. */
  readonly type: string;
  readonly array: boolean;
  readonly notNull: boolean;
  readonly default: string | undefined;
};

export type KeySpec = { readonly columns: readonly string[] };

export type TableSpec = Named & {
  readonly columns: readonly ColumnSpec[];
  readonly primaryKey: KeySpec | undefined;
  readonly uniques: readonly (KeySpec & { readonly nullsNotDistinct: boolean })[];
  readonly indexes: readonly (KeySpec & { readonly unique: boolean })[];
};

type EnumSpec = Named & { readonly labels: readonly string[] };
// A base follows its domain's name, since generate refuses a changed base.
type DomainSpec = Named & { readonly base: "integer" | "text" };
type Types = { readonly enums: readonly EnumSpec[]; readonly domains: readonly DomainSpec[] };

/** A Definition as plain data, so fast-check can print and shrink it. */
export type Spec = Types & { readonly tables: readonly TableSpec[] };

// Each scalar type with the defaults a column of it may take. The name pools stay small, so the
// two Definitions of a pair often share a table, column, enum, or domain.
const SCALARS: Readonly<Record<string, readonly string[]>> = {
  integer: ["0", "1"],
  bigint: ["0"],
  text: ["'x'", "''"],
  boolean: ["true", "false"],
};

const isScalar = (type: string): boolean => Object.hasOwn(SCALARS, type);

const LABELS = ["x", "y", "z"];

const enumSpecs: fc.Arbitrary<EnumSpec[]> = fc.uniqueArray(
  fc.record({
    name: fc.constantFrom("e0", "e1"),
    labels: fc.uniqueArray(fc.constantFrom(...LABELS), { minLength: 1, maxLength: 3 }),
  }),
  { selector: (spec) => spec.name, maxLength: 2 },
);

const domainSpecs: fc.Arbitrary<DomainSpec[]> = fc.subarray<DomainSpec>([
  { name: "d0", base: "integer" },
  { name: "d1", base: "text" },
]);

function defaultsOf(type: string, array: boolean, types: Types): readonly string[] {
  if (array) return ["'{}'"];
  const spec = types.enums.find((entry) => entry.name === type);
  if (spec !== undefined) return spec.labels.map((label) => `'${label}'`);
  return SCALARS[types.domains.find((entry) => entry.name === type)?.base ?? type]!;
}

function columnSpec(name: string, types: Types): fc.Arbitrary<ColumnSpec> {
  const names = [...types.enums, ...types.domains].map((spec) => spec.name);
  return fc
    .record({
      type: fc.constantFrom(...Object.keys(SCALARS), ...names),
      array: fc.boolean(),
      notNull: fc.boolean(),
    })
    .chain(({ type, array, notNull }) =>
      fc
        .option(fc.constantFrom(...defaultsOf(type, array, types)), { nil: undefined })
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

function tableSpec(name: string, types: Types): fc.Arbitrary<TableSpec> {
  return fc
    .uniqueArray(fc.constantFrom("a", "b", "c"), { minLength: 1, maxLength: 3 })
    .chain((names) =>
      fc.record({
        name: fc.constant(name),
        columns: fc.tuple(...names.map((column) => columnSpec(column, types))),
        primaryKey: primaryKeys(names),
        uniques: uniques(names),
        indexes: indexes(names),
      }),
    )
    .map((table) => expressible(table));
}

const TABLES = ["t0", "t1"];

export const specs: fc.Arbitrary<Spec> = fc
  .record({ enums: enumSpecs, domains: domainSpecs })
  .chain((types) =>
    fc
      .uniqueArray(fc.constantFrom(...TABLES), { maxLength: 2 })
      .chain((names) => fc.tuple(...names.map((name) => tableSpec(name, types))))
      .map((tables) => Object.assign({ tables }, types)),
  );

const keepOr = <T>(value: T, fresh: fc.Arbitrary<T>): fc.Arbitrary<T> =>
  fc.oneof(fc.constant(value), fresh);

const keepsType = (type: string, types: Types): boolean =>
  isScalar(type) || types.domains.some((spec) => spec.name === type);

/** A kept column whose type or default label `types` lost falls back to text, or loses the default. */
function fitted(column: ColumnSpec, types: Types): ColumnSpec {
  if (keepsType(column.type, types)) return column;
  const labels = types.enums.find((spec) => spec.name === column.type)?.labels;
  if (labels === undefined) return { ...column, type: "text", default: undefined };
  return column.default === undefined || labels.some((label) => `'${label}'` === column.default)
    ? column
    : { ...column, default: undefined };
}

/** `column` kept, with one attribute changed, or drawn again. */
function columnVariant(column: ColumnSpec, types: Types): fc.Arbitrary<ColumnSpec> {
  const kept = fitted(column, types);
  const defaults = defaultsOf(kept.type, kept.array, types);
  return fc.oneof(
    fc.constant(kept),
    fc.constant({ ...kept, notNull: !kept.notNull }),
    fc
      .option(fc.constantFrom(...defaults), { nil: undefined })
      .map((value) => Object.assign({}, kept, { default: value })),
    columnSpec(kept.name, types),
  );
}

/** The keys that read only `columns`, since Postgres drops a key with its column. */
export function within<T extends KeySpec>(entries: readonly T[], columns: readonly string[]): T[] {
  return entries.filter((key) => key.columns.every((name) => columns.includes(name)));
}

/** `table` with each column kept, changed, or dropped, and each kind of key kept or drawn again. */
function variant(table: TableSpec, types: Types): fc.Arbitrary<TableSpec> {
  const names = table.columns.map((column) => column.name);
  return fc
    .record({
      name: fc.constant(table.name),
      columns: fc
        .tuple(...table.columns.map((column) => columnVariant(column, types)))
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

/** Each way to add, remove, or swap two labels of one enum, the rest kept. */
function labelEdits(enums: readonly EnumSpec[]): EnumSpec[][] {
  return enums.flatMap((spec, at) => {
    const edits: (readonly string[])[] = [
      ...LABELS.filter((label) => !spec.labels.includes(label)).flatMap((label) =>
        // An insert at each position, so the new label lands first, between, or last.
        spec.labels
          .map((_, index) => spec.labels.toSpliced(index, 0, label))
          .concat([[...spec.labels, label]]),
      ),
      ...spec.labels
        .map((_, index) => spec.labels.toSpliced(index, 1))
        .filter((rest) => rest.length > 0),
      ...spec.labels.flatMap((first, one) =>
        spec.labels
          .slice(one + 1)
          .map((other, offset) => spec.labels.with(one, other).with(one + 1 + offset, first)),
      ),
    ];
    return edits.map((labels) => enums.with(at, { name: spec.name, labels }));
  });
}

/** `enums` kept, drawn again, or with one label of one enum added, removed, or moved. */
function nearEnums(enums: readonly EnumSpec[]): fc.Arbitrary<readonly EnumSpec[]> {
  const edits = labelEdits(enums);
  const edited = edits.length === 0 ? [] : [fc.constantFrom(...edits)];
  return fc.oneof(fc.constant(enums), enumSpecs, ...edited);
}

/** `from` with a few parts changed, so the pair shares most of its tables, columns, and types. */
export function near(from: Spec): fc.Arbitrary<Spec> {
  const domains = fc.oneof(fc.constant(from.domains), domainSpecs);
  return fc.record({ enums: nearEnums(from.enums), domains }).chain((types) =>
    fc
      .tuple(
        ...TABLES.map((name) => {
          const table = from.tables.find((entry) => entry.name === name);
          const fresh = fc.option(tableSpec(name, types), { nil: undefined });
          return table === undefined ? fresh : fc.oneof(variant(table, types), fresh);
        }),
      )
      .map((tables) =>
        Object.assign({ tables: tables.filter((table) => table !== undefined) }, types),
      ),
  );
}

/**
 * `from` with one label of one enum added, removed, or moved and every table kept, so a column on
 * that enum stays and its type changes under it. Without an enum, `near`.
 */
export function relabelled(from: Spec): fc.Arbitrary<Spec> {
  const edits = labelEdits(from.enums);
  if (edits.length === 0) return near(from);
  return fc.constantFrom(...edits).map((enums) => {
    const types = { enums, domains: from.domains };
    const tables = from.tables.map((table) =>
      Object.assign({}, table, { columns: table.columns.map((column) => fitted(column, types)) }),
    );
    return Object.assign({ tables }, types);
  });
}
