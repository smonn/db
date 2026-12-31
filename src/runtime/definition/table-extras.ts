import type { Columns } from "./column.ts";
import type { CheckedForeignKeys, ForeignKeyEntries } from "./foreign-key-entries.ts";
import type { IndexEntry } from "./index-entries.ts";
import type { SqlExpression } from "./index-expressions.ts";
import type { ColumnRefs, KeyRef, OwnRef, Ref } from "./refs.ts";

// An unresolved column can be `any` after another type error. Only a literal true marks it.
type Marked<Flag extends boolean> = false extends Flag ? false : true extends Flag ? true : false;

type KeyedColumns<C extends Columns> = {
  [Name in keyof C & string]: Marked<C[Name]["~types"]["primaryKey"]> extends true ? Name : never;
}[keyof C & string];

type IsUnion<T, U = T> = [T] extends [never]
  ? false
  : T extends unknown
    ? [U] extends [T]
      ? false
      : true
    : never;

type PrimaryKeyProblem<C extends Columns, Extras> =
  IsUnion<KeyedColumns<C>> extends true
    ? "Declare a composite primary key in defineTable's second callback"
    : [KeyedColumns<C>] extends [never]
      ? never
      : "primaryKey" extends PossibleKeys<Extras>
        ? "Remove primaryKey() from the column or remove the table's primaryKey"
        : never;

type KeyRefs<C extends Columns> = readonly [KeyRef<C>, KeyRef<C>, ...KeyRef<C>[]];

/** A composite key's columns, or its columns and the constraint name that replaces the derived one. */
type KeyEntry<C extends Columns> = KeyRefs<C> | NamedKey<C>;

type NamedKey<C extends Columns> = { readonly name: string; readonly columns: KeyRefs<C> };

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
  [Name in keyof C & string]: Marked<C[Name]["~types"]["generatedAs"]> extends true ? Name : never;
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

/**
 * The table-level entries contextualize the second callback's references and tuples. When the
 * return fails this shape, TypeScript can fall back to the constraint during inference. Its
 * assignment error then describes the callback first and can name the bad property in the details.
 */
type TableExtras<C extends Columns> = GeneratedEntry<C> & {
  /** The table's SQL name before this change; generate ignores it once the old name is gone. */
  readonly renamedFrom?: string;
  /** The table's SQL name in place of its key, for a name casing can't produce. */
  readonly name?: string;
  readonly primaryKey?: KeyEntry<C>;
  readonly unique?: readonly UniqueEntry<C>[];
  readonly foreignKeys?: ForeignKeyEntries<C>;
  /** The empty tuple makes TypeScript infer a tuple, so two partial indexes on one column set stay apart. */
  readonly indexes?: readonly [] | readonly IndexEntry<KeyRef<C>, OwnRef<C>>[];
};

export type TableExtraKey = keyof TableExtras<Columns>;

declare const uninferred: unique symbol;

/**
 * `defineTable`'s `C` before TypeScript infers it from the first callback. TypeScript checks a
 * callback with no parameter in that first pass, so the default marks the pass apart from a
 * declared wide `Columns`.
 */
export type UninferredColumns = Columns & { readonly [uninferred]: true };

// Wait for a tuple before checking for omission. With predeclared columns, TypeScript
// can check a conditional callback against the required signature while inferring its
// parameter, so it reports the undefined branch before we can give the hint.
type GeneratedCallback<C extends Columns, Args> = [GeneratedColumns<C>] extends [never]
  ? "optional"
  : [Args] extends [[unknown?]]
    ? [Args] extends [[(t: never) => unknown]]
      ? "required"
      : "missing"
    : "required";

// Explicit undefined preserves the callback's inferred return under exactOptionalPropertyTypes.
type OptionalExtras<C extends Columns, Result> = [
  extras?: ((t: ColumnRefs<C>) => Result) | undefined,
];

/** A required callback points errors at its return value instead of the whole argument list. */
export type ExtrasArgs<C extends Columns, Args = never> = [C] extends [UninferredColumns]
  ? OptionalExtras<C, object>
  : GeneratedCallback<C, Args> extends "required"
    ? [extras: (t: ColumnRefs<C>) => Checked<C, Args>]
    : OptionalExtras<C, Checked<C, Args>>;

type Checked<C extends Columns, Args> = TableExtras<C> & {
  readonly [uninferred]?: never;
} & CheckedForeignKeys<C, Args> &
  CheckedGenerated<C, Args> &
  CheckedExtraKeys<Args>;

type CheckedExtraKeys<Args> = Args extends [(t: never) => infer Given]
  ? Record<Exclude<DeclaredKeys<Given>, TableExtraKey>, never>
  : unknown;

type DeclaredKeys<T> = T extends unknown
  ? keyof { [K in keyof T as ConcreteKey<K>]: never }
  : never;

type PossibleKeys<T> = T extends unknown
  ? {
      [K in DeclaredKeys<T>]: T extends { readonly [Key in K]?: never } ? never : K;
    }[DeclaredKeys<T>]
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

// The fallback Checked type has an optional primaryKey even when the caller supplied none.
// Check possible callbacks for misuse. Only definite callbacks supply conflict targets.
type PossibleExtras<Callback> = Callback extends (t: never) => infer R
  ? typeof uninferred extends DeclaredKeys<R>
    ? never
    : R
  : never;

type EntryOf<Extras, K extends PropertyKey> = Extras extends unknown
  ? K extends keyof Extras
    ? Extras[K]
    : never
  : never;

type UniqueListEntry<List> = List extends readonly (infer Entry)[] ? Entry : never;

type ExtraEntryKeys<Entry, Shape> = Entry extends Shape
  ? Exclude<PossibleKeys<Entry>, keyof Shape>
  : never;

type KeyLabel<K> =
  IsUnion<K> extends true
    ? "the extra keys"
    : K extends string | number
      ? `'${K}'`
      : "the symbol key";

type FirstProblem<Problem, Next> = [Problem] extends [never] ? Next : Problem;

type KeyEntryProblem<C extends Columns, Extras> = FirstProblem<
  `Remove ${KeyLabel<ExtraEntryKeys<EntryOf<Extras, "primaryKey">, NamedKey<C>>>} from the table's primaryKey entry`,
  `Remove ${KeyLabel<ExtraEntryKeys<UniqueListEntry<EntryOf<Extras, "unique">>, UniqueEntry<C>>>} from the table's unique entry`
>;

type MissingGeneratedProblem<C extends Columns, Args> =
  GeneratedCallback<C, Args> extends "missing"
    ? "Add the generated expressions in defineTable's second callback"
    : never;

/** Checked after inference so the call's expected parameter prints the instruction. */
export type CheckedDefinition<C extends Columns, Args extends unknown[]> = FirstProblem<
  PrimaryKeyProblem<C, PossibleExtras<Args[0]>>,
  FirstProblem<
    KeyEntryProblem<C, PossibleExtras<Args[0]>>,
    FirstProblem<MissingGeneratedProblem<C, Args>, unknown>
  >
>;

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
