import type { Columns } from "./column.ts";
import type { CheckedForeignKeys, ForeignKeyEntries } from "./foreign-key-entries.ts";
import type { IndexEntry } from "./index-entries.ts";
import type { SqlExpression } from "./index-expressions.ts";
import type { ColumnRefs, KeyRef, OwnRef, Ref } from "./refs.ts";

type KeyedColumns<C extends Columns> = {
  [Name in keyof C & string]: C[Name]["~types"]["primaryKey"] extends true ? Name : never;
}[keyof C & string];

type IsUnion<T, U = T> = [T] extends [never]
  ? false
  : T extends unknown
    ? [U] extends [T]
      ? false
      : true
    : never;

type KeyRefs<C extends Columns> = readonly [KeyRef<C>, KeyRef<C>, ...KeyRef<C>[]];

/** A composite key's columns, or its columns and the constraint name that replaces the derived one. */
type KeyEntry<C extends Columns> =
  | KeyRefs<C>
  | { readonly name: string; readonly columns: KeyRefs<C> };

/** A unique constraint over at least two columns; one column calls `unique()` instead. */
type UniqueEntry<C extends Columns> = {
  readonly columns: KeyRefs<C>;
  /** Replaces the derived name, `<table>_<columns joined by _>_key`. */
  readonly name?: string;
  /** Treats NULLs as equal, so two rows with the same columns and a NULL conflict. */
  readonly nullsNotDistinct?: boolean;
};

/** The columns `.generatedAs()` marked, each of which the second callback's `generated` must cover. */
type GeneratedColumns<C extends Columns> = {
  [Name in keyof C & string]: C[Name]["~types"]["generatedAs"] extends true ? Name : never;
}[keyof C & string];

/** Each marked column's expression, as an `sql` expression over the table's references (ADR-0034). */
type GeneratedEntry<C extends Columns> = [GeneratedColumns<C>] extends [never]
  ? { readonly generated?: Readonly<Record<string, never>> }
  : { readonly generated: { readonly [Name in GeneratedColumns<C>]: SqlExpression } };

/**
 * Refuses a `generated` key of no marked column, which TypeScript's excess property check misses
 * in a callback's return value.
 */
type CheckedGenerated<C extends Columns, Args> = Args extends [
  (t: never) => { readonly generated: infer Given },
]
  ? [Exclude<keyof Given, GeneratedColumns<C>>] extends [never]
    ? unknown
    : {
        readonly generated: {
          readonly [
            K in Exclude<keyof Given, GeneratedColumns<C>>
          ]: `${K & string} is no column that calls generatedAs()`;
        };
      }
  : unknown;

/** The table-level entries, keyed by kind. Later kinds (checks) join here. */
type TableExtras<C extends Columns> = GeneratedEntry<C> & {
  /** The table's SQL name before this change; generate ignores it once the old name is gone. */
  readonly renamedFrom?: string;
  /** The table's SQL name in place of its key, for a name casing can't produce. */
  readonly name?: string;
  readonly unique?: readonly UniqueEntry<C>[];
  readonly foreignKeys?: ForeignKeyEntries<C>;
  /** The empty tuple makes TypeScript infer a tuple, so two partial indexes on one column set stay apart. */
  readonly indexes?: readonly [] | readonly IndexEntry<KeyRef<C>, OwnRef<C>>[];
} & ([KeyedColumns<C>] extends [never]
    ? { readonly primaryKey?: KeyEntry<C> }
    : { readonly primaryKey?: never });

export type TableExtraKey = keyof TableExtras<Columns>;

declare const uninferred: unique symbol;

/**
 * `defineTable`'s `C` before TypeScript infers it from the first callback. TypeScript checks a
 * callback with no parameter in that first pass, so the default marks the pass apart from a
 * declared wide `Columns`.
 */
export type UninferredColumns = Columns & { readonly [uninferred]: true };

/**
 * The arguments after the columns; a misuse of the primary key leaves no argument list that fits.
 * In the first inference pass any object fits, and the full check runs once `C` is known.
 */
export type ExtrasArgs<C extends Columns, Args = never> = [C] extends [UninferredColumns]
  ? [extras?: (t: ColumnRefs<C>) => object]
  : IsUnion<KeyedColumns<C>> extends true
    ? [
        extras: (t: ColumnRefs<C>) => {
          readonly primaryKey?: never;
          readonly "several columns call primaryKey(); declare a composite key in the second callback": never;
        },
      ]
    : [GeneratedColumns<C>] extends [never]
      ? [extras?: (t: ColumnRefs<C>) => Checked<C, Args>]
      : [extras: (t: ColumnRefs<C>) => Checked<C, Args>];

type Checked<C extends Columns, Args> = TableExtras<C> &
  CheckedForeignKeys<C, Args> &
  CheckedGenerated<C, Args> &
  CheckedExtraKeys<Args>;

type CheckedExtraKeys<Args> = Args extends [(t: never) => infer Given]
  ? Record<Exclude<DeclaredKeys<Given>, TableExtraKey>, never>
  : unknown;

type DeclaredKeys<T> = T extends unknown
  ? keyof { [K in keyof T as ConcreteKey<K>]: never }
  : never;

// Making a concrete key optional weakens the record. An index signature already allows no keys.
type ConcreteKey<K extends PropertyKey> =
  Partial<Record<K, unknown>> extends Record<K, unknown> ? never : K;

type ListedRefs<Entry> = Entry extends { readonly columns: infer Listed } ? Listed : Entry;

export type KeyOf<C extends Columns, Args extends unknown[]> = Args extends [
  (t: never) => { readonly primaryKey: infer Entry },
]
  ? ListedRefs<Entry> extends readonly Ref<infer K, C>[]
    ? K
    : never
  : KeyedColumns<C>;

/**
 * One column set a conflict target may name: its column keys as a union, since Postgres infers
 * the arbiter in any column order, and `false` for a full key or the position of the partial
 * unique index behind it, which keeps two partial indexes on one column set apart.
 */
export type KeySet = readonly [columns: string, partial: false | string];

type ReturnOf<Args extends unknown[]> = Args extends [(t: never) => infer R] ? R : unknown;

type ColumnKeySets<C extends Columns> = {
  [Name in keyof C & string]: C[Name]["~types"]["key"] extends true
    ? readonly [Name, false]
    : never;
}[keyof C & string];

type PrimaryKeySet<K extends string> = [K] extends [never] ? never : readonly [K, false];

type UniqueSets<C extends Columns, R> = R extends { readonly unique: readonly (infer Entry)[] }
  ? Entry extends { readonly columns: readonly Ref<infer N, C>[] }
    ? readonly [N, false]
    : never
  : never;

type KeyNameOf<C extends Columns, Key> =
  Key extends Ref<infer N, C> ? N : Key extends { readonly key: Ref<infer N, C> } ? N : never;

/** An index key that is neither a ref nor a wrapped ref is an expression, which no column list names. */
type HasExpression<C extends Columns, Keys extends readonly unknown[]> = [
  Exclude<Keys[number], OwnRef<C> | { readonly key: OwnRef<C> }>,
] extends [never]
  ? false
  : true;

type IndexSet<C extends Columns, Entry, At> = Entry extends {
  readonly unique: true;
  readonly columns: infer Keys extends readonly unknown[];
}
  ? HasExpression<C, Keys> extends true
    ? never
    : readonly [
        KeyNameOf<C, Keys[number]>,
        // An array, not a tuple, gives no position, so its partial indexes share one set.
        Entry extends { readonly where: object } ? (At extends string ? At : "partial") : false,
      ]
  : never;

type IndexSets<C extends Columns, R> = R extends {
  readonly indexes: infer List extends readonly unknown[];
}
  ? { [At in keyof List]: IndexSet<C, List[At], At> }[number]
  : never;

/** Every column set the table declares unique, one `KeySet` each. */
export type KeySetsOf<C extends Columns, Args extends unknown[]> =
  | PrimaryKeySet<KeyOf<C, Args>>
  | ColumnKeySets<C>
  | UniqueSets<C, ReturnOf<Args>>
  | IndexSets<C, ReturnOf<Args>>;
