import * as fc from "fast-check";
import {
  near,
  relabelled,
  specs,
  within,
  type ColumnSpec,
  type KeySpec,
  type Spec,
  type TableSpec,
} from "./convergence-specs.test-helper.ts";

type Pair = [Spec, Spec];

/** One key for each table, column, enum, and domain of `spec`: what a rename can name. */
const renameable = (spec: Spec): string[] => [
  ...spec.enums.map(({ name }) => `enum ${name}`),
  ...spec.domains.map(({ name }) => `domain ${name}`),
  ...spec.tables.flatMap((table) => [
    `table ${table.name}`,
    ...table.columns.map(({ name }) => `column ${table.name}.${name}`),
  ]),
];

/** `spec` under a new name, marked with the old one, when `chosen` holds `key`. */
function marked<T extends { readonly name: string }>(
  spec: T,
  key: string,
  chosen: ReadonlySet<string>,
): T & { readonly renamedFrom?: string } {
  // No `from` holds a name ending in `r`, so a rename never meets the name it takes.
  return chosen.has(key) ? { ...spec, name: `${spec.name}r`, renamedFrom: spec.name } : spec;
}

/** Each old name in `marks`, with the name it has now. */
const newNames = (
  marks: readonly { readonly name: string; readonly renamedFrom?: string }[],
): ReadonlyMap<string, string> =>
  new Map(
    marks.flatMap(({ name, renamedFrom }) =>
      renamedFrom === undefined ? [] : [[renamedFrom, name]],
    ),
  );

function renamedTable(
  table: TableSpec,
  types: ReadonlyMap<string, string>,
  chosen: ReadonlySet<string>,
): TableSpec {
  const columns = table.columns.map((column) =>
    marked(
      { ...column, type: types.get(column.type) ?? column.type },
      `column ${table.name}.${column.name}`,
      chosen,
    ),
  );
  const names = newNames(columns);
  const over = <T extends KeySpec>(key: T): T => ({
    ...key,
    columns: key.columns.map((name) => names.get(name) ?? name),
  });
  const next = {
    ...table,
    columns,
    primaryKey: table.primaryKey === undefined ? undefined : over(table.primaryKey),
    uniques: table.uniques.map((unique) => over(unique)),
    indexes: table.indexes.map((index) => over(index)),
  };
  return marked(next, `table ${table.name}`, chosen);
}

/** Picks which kinds of a pair rename, from the kept keys grouped by kind. */
type PickKinds = (kinds: string[][]) => fc.Arbitrary<string[][]>;

const oneKind: PickKinds = (kinds) => fc.constantFrom(...kinds).map((kind) => [kind]);
const someKinds: PickKinds = (kinds) =>
  fc.oneof(fc.constant(kinds), fc.subarray(kinds, { minLength: 1 }));

/**
 * Some of the `kept` keys of the kinds `pick` picks. Kinds come first, so an enum or domain renames
 * as often as the far more numerous columns.
 */
function chosenFrom(kept: readonly string[], pick: PickKinds): fc.Arbitrary<string[]> {
  const byKind = Object.values(Object.groupBy(kept, (key) => key.split(" ")[0]!));
  return pick(byKind.map((keys) => keys!))
    .chain((kinds) => fc.tuple(...kinds.map((keys) => fc.subarray(keys, { minLength: 1 }))))
    .map((keys) => keys.flat());
}

/** `from` and `to`, with some of what `to` kept from `from` renamed in `to`. */
function renamed(from: Spec, to: Spec, pick: PickKinds): fc.Arbitrary<Pair> {
  const held = new Set(renameable(from));
  const kept = renameable(to).filter((key) => held.has(key));
  if (kept.length === 0) return fc.constant([from, to]);
  return chosenFrom(kept, pick).map((keys): Pair => {
    const chosen = new Set(keys);
    const enums = to.enums.map((spec) => marked(spec, `enum ${spec.name}`, chosen));
    const domains = to.domains.map((spec) => marked(spec, `domain ${spec.name}`, chosen));
    const types = newNames([...enums, ...domains]);
    const tables = to.tables.map((table) => renamedTable(table, types, chosen));
    return [from, { enums, domains, tables }];
  });
}

/** `column` kept, retyped to text, which every type casts to so generate runs it, or dropped. */
const cut = (column: ColumnSpec): fc.Arbitrary<ColumnSpec | undefined> =>
  fc.constantFrom(column, { ...column, type: "text", default: undefined }, undefined);

/** `table` with each column cut. A table keeps at least one column. */
function cutTable(table: TableSpec): fc.Arbitrary<TableSpec> {
  return fc.tuple(...table.columns.map((column) => cut(column))).map((drawn) => {
    const columns = drawn.filter((column) => column !== undefined);
    if (columns.length === 0) return table;
    const names = columns.map(({ name }) => name);
    const [primaryKey] = within(table.primaryKey === undefined ? [] : [table.primaryKey], names);
    const uniques = within(table.uniques, names);
    return Object.assign({}, table, {
      columns,
      primaryKey,
      uniques,
      indexes: within(table.indexes, names),
    });
  });
}

/** `from` with only columns dropped or retyped, so the renames of the pair run beside those. */
const trimmed = (from: Spec): fc.Arbitrary<Spec> =>
  fc
    .tuple(...from.tables.map((table) => cutTable(table)))
    .map((tables) => Object.assign({}, from, { tables }));

const changed: fc.Arbitrary<Pair> = fc.oneof(
  fc.tuple(specs, specs),
  specs.chain((from) => near(from).map((to): Pair => [from, to])),
  specs.chain((from) => relabelled(from).map((to): Pair => [from, to])),
);

/**
 * Two Definitions, for generate to migrate from one to the other. The second is the first with only
 * renames, or with renames beside dropped or retyped columns, or it is drawn apart from the first,
 * near it, or with one enum label changed, and may rename too.
 */
const pairs: fc.Arbitrary<Pair> = fc.oneof(
  { weight: 1, arbitrary: specs.chain((from) => renamed(from, from, oneKind)) },
  {
    weight: 1,
    arbitrary: specs.chain((from) => trimmed(from).chain((to) => renamed(from, to, someKinds))),
  },
  {
    weight: 2,
    arbitrary: changed.chain(([from, to]) =>
      fc.oneof(fc.constant<Pair>([from, to]), renamed(from, to, someKinds)),
    ),
  },
);

/** A pair, and whether the Dev database holds the first from an uncommitted `current.sql`. */
export const cases: fc.Arbitrary<[Pair, boolean]> = fc.tuple(pairs, fc.boolean());

export const SEEDS = [1, 2, 3] as const;
export const RUNS_PER_SEED = 64;
