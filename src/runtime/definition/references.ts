import type { ComparableClass } from "./sql-class.ts";

export type ForeignKeyAction = "no action" | "restrict" | "cascade" | "set null" | "set default";

export type ForeignKeyOptions = {
  /** Replaces the name Postgres would derive, `<table>_<column>_fkey`. */
  readonly name?: string;
  /** Defaults to `"no action"`. */
  readonly onDelete?: ForeignKeyAction;
  /** Defaults to `"no action"`. */
  readonly onUpdate?: ForeignKeyAction;
  /** Makes the constraint `DEFERRABLE` with this initial mode; without it the constraint is not deferrable. */
  readonly deferrable?: "immediate" | "deferred";
};

/** What a second-callback `foreignKeys` entry takes beside its columns; `match` only matters for several. */
export type TableForeignKeyOptions = ForeignKeyOptions & {
  /** Defaults to `"simple"`. */
  readonly match?: "simple" | "full";
};

/** A foreign key declared in the second callback, before `defineDatabase` resolves its target. */
export type DeclaredForeignKey = {
  readonly columns: readonly string[];
  /** The table's own column keys for a self reference, or a thunk of another table's columns. */
  readonly references: readonly string[] | (() => readonly KeyPart[]);
  readonly options: TableForeignKeyOptions;
};

/** A column that can be part of a key. `defineDatabase` checks that a foreign key points at a whole key. */
export type KeyPart<V = unknown> = Omit<Target<V>, "~types"> & {
  readonly "~types": Omit<Target<V>["~types"], "key"> & {
    readonly key: boolean;
    readonly sqlClass?: ComparableClass;
  };
};

/** A column's foreign key before `defineDatabase` finds the table its target belongs to. */
export type ColumnReference = {
  /** A thunk, so tables in two files that import each other load in either order. */
  readonly target: () => Target<unknown>;
  readonly options: ForeignKeyOptions;
};

/**
 * A foreign key points to a primary key or unique column holding a `V`. TypeScript compares the
 * thunk's returned column with this shape and shows the differing value or key flag in the
 * assignment error's details.
 */
export type Target<V> = {
  readonly state: { readonly primaryKey: boolean; readonly unique: boolean };
  readonly "~types": {
    readonly value: V;
    readonly notNull: boolean;
    readonly primaryKey: boolean;
    readonly key: true;
  };
};
