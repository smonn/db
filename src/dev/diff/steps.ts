import type {
  Catalog,
  ColumnRename,
  DomainRename,
  EnumRename,
  GeneratedPayload,
  Key,
  LabelRename,
  TableRename,
} from "../catalog/index.ts";
import type { OrderedHazards } from "./hazards.ts";
import type { FactOf } from "./statements.ts";

export type TypeTarget = {
  "create enum": "enum";
  "add enum value": "enum";
  "drop enum": "enum";
  "create domain": "domain";
  "alter domain default": "domain";
  "alter domain not null": "domain";
  "add domain check": "domain check";
  "drop domain check": "domain check";
  "drop domain": "domain";
  "rename enum": "enum";
  "rename enum label": "enum";
  "rename domain": "domain";
  "rename domain check": "domain check";
  "rename replaced type": "enum" | "domain";
  "drop replaced type": "enum" | "domain";
};

type TypeCarries = {
  /** The type of the other kind that takes the name, if any. */
  "drop enum": { readonly becomes: FactOf<"domain"> | undefined };
  "drop domain": { readonly becomes: FactOf<"enum"> | undefined };
  /** The enum as the `from` catalog has it, and the label to add to it. */
  "add enum value": { readonly before: FactOf<"enum">; readonly label: string };
  /** The renamed type's fact is the `from` catalog's, which already holds the renamed type. */
  "rename enum": { readonly rename: EnumRename };
  "rename enum label": { readonly rename: LabelRename };
  "rename domain": { readonly rename: DomainRename };
  /** The check's name before the rename; its fact is the `to` catalog's. */
  "rename domain check": { readonly was: string };
  /** The name the old type takes while the table of its name is created, and drops under. */
  "rename replaced type": { readonly aside: string };
  "drop replaced type": { readonly aside: string };
};

export type DerivedTarget = {
  "rename constraint": "primary key" | "unique" | "foreign key";
  "rename index": "index";
  "rename sequence": "identity";
};

/** The name before the rename; the fact is the `to` catalog's, which holds the new one. */
type DerivedCarries = { readonly [A in keyof DerivedTarget]: { readonly was: string } };

/**
 * A generated column drops and adds as a kind of its own so it can drop before the columns its
 * expression reads and be added after them.
 */
export type ColumnTarget = {
  "drop generated column": "column";
  "drop column": "column";
  "add column": "column";
  "add generated column": "column";
  "alter type": "column";
};

/** A column `ALTER COLUMN` can't convert, as the add after its drop brings it back. */
export type Returning = {
  readonly column: FactOf<"column">;
  /** How the column stores its new expression, or `undefined` when it comes back plain. */
  readonly storage: GeneratedPayload["storage"] | undefined;
};

type ColumnCarries = {
  /** What the plan adds back in the column's place, or `undefined` when the column is gone. */
  "drop generated column": { readonly back: Returning | undefined };
  "drop column": { readonly back: Returning | undefined };
  "alter type": {
    /** The column as the `from` catalog has it, since a type change's hazards depend on both types. */
    readonly before: FactOf<"column">;
    /** The ` using` clause the retype needs, or `""`. */
    readonly using: string;
    readonly stored: StaysStored;
  };
};

/** Whether both catalogs have the column stored generated, which Postgres won't retype with `USING`. */
type StaysStored = boolean;

/**
 * An enum whose labels `ADD VALUE` can't reach, since one was removed or moved: the old type
 * renames to `aside`, a new one takes its name, and each column using it retypes (ADR-0023).
 */
export type Swap = {
  /** The enum as `from` has it. */
  readonly before: FactOf<"enum">;
  readonly after: FactOf<"enum">;
  /** The name the old type takes while its columns move to the new one. */
  readonly aside: string;
  /** Whether a label is gone, so a row holding it can't convert. */
  readonly removesLabel: boolean;
  /** The domains over the enum that both catalogs hold, as `from` has them. */
  readonly domains: readonly FactOf<"domain">[];
};

export type SwapTarget = {
  "rename enum aside": "enum";
  "drop enum aside": "enum";
  "swap retype": "column";
};

type SwapCarries = {
  "rename enum aside": { readonly swap: Swap };
  "drop enum aside": { readonly swap: Swap };
  "swap retype": { readonly swap: Swap; readonly stored: StaysStored };
};

/** How a column both catalogs hold changes type: the action that retypes it, without its fact. */
export type Retype = {
  [K in "alter type" | "swap retype"]: { readonly kind: K } & (ColumnCarries & SwapCarries)[K];
}["alter type" | "swap retype"];

type Target = SwapTarget &
  TypeTarget &
  DerivedTarget &
  ColumnTarget & {
    "rename table": "table";
    "rename column": "column";
    "alter domain base": "domain";
    "drop foreign key": "foreign key";
    "drop unique": "unique";
    "drop index": "index";
    "drop primary key": "primary key";
    "drop table": "table";
    "drop schema": "schema";
    "create schema": "schema";
    "create table": "table";
    "drop default": "default";
    "drop identity": "identity";
    "drop expression": "generated";
    "set not null": "column";
    "drop not null": "column";
    "set default": "default";
    "add identity": "identity";
    "set identity mode": "identity";
    "set expression": "generated";
    "add primary key": "primary key";
    "add unique": "unique";
    "add index": "index";
    "add foreign key": "foreign key";
  };

type ActionKind = keyof Target;

/** The kinds that write SQL. Postgres has no statement for the rest, which only a refusal reads. */
export type StatementKind = Exclude<ActionKind, "alter domain base">;

/** What an action needs beyond its fact. */
type Carries = SwapCarries &
  TypeCarries &
  DerivedCarries &
  ColumnCarries & {
    /** The renamed object's fact is the `from` catalog's, which already holds the renamed object. */
    "rename table": { readonly rename: TableRename };
    "rename column": { readonly rename: ColumnRename };
    /** The domain as the `from` catalog has it. */
    "alter domain base": { readonly before: FactOf<"domain"> };
  };

/**
 * One statement-sized change. Drops and declared renames use the `from` catalog, which already
 * holds the declared renames. Creates and derived renames use `to`.
 */
export type Action<A extends ActionKind = ActionKind> = {
  [K in A]: { readonly kind: K; readonly fact: FactOf<Target[K]> } & (K extends keyof Carries
    ? Carries[K]
    : unknown);
}[A];

export type Catalogs = { readonly from: Catalog; readonly to: Catalog };

/**
 * The catalogs with what `decide` settled from them, for building the actions. Nothing that reads
 * an action takes this: an action carries the decision behind it.
 */
export type Decided = Catalogs & {
  /** By the type's name as a column's `type` spells it. */
  readonly swaps: ReadonlyMap<string, Swap>;
  readonly replaced: ReadonlyMap<Key, Replaced>;
  readonly retypes: ReadonlyMap<Key, Retype>;
  readonly rebuilt: ReadonlyMap<Key, Returning>;
};

/**
 * An enum or domain that a table of the same name replaces. A table and a type share one pool of
 * names, so the table can't be created while the type holds the name, and the type can't drop
 * while a column still uses it. The type renames to `aside` first and drops last, as in a swap.
 */
export type Replaced = {
  readonly type: FactOf<"enum" | "domain">;
  readonly aside: string;
};

type Step<A extends StatementKind> = {
  /** Most steps read only their fact; a step that also needs what its action carries takes the action. */
  readonly render: (fact: FactOf<Target[A]>, catalogs: Catalogs, action: Action<A>) => string;
  /** Classified from the catalogs the action reads, never from the SQL it renders. */
  readonly hazards: (action: Action<A>, catalogs: Catalogs) => OrderedHazards;
};

export type Steps<K extends StatementKind = StatementKind> = { readonly [A in K]: Step<A> };
