import type {
  Catalog,
  ColumnRename,
  DomainRename,
  EnumRename,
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

type ColumnCarries = {
  /** The column as the `from` catalog has it, since a type change's hazards depend on both types. */
  "alter type": { readonly before: FactOf<"column"> };
};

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
};

export type SwapTarget = {
  "rename enum aside": "enum";
  "drop enum aside": "enum";
  "swap retype": "column";
};

type SwapCarries = { readonly [A in keyof SwapTarget]: { readonly swap: Swap } };

type Target = SwapTarget &
  TypeTarget &
  DerivedTarget &
  ColumnTarget & {
    "rename table": "table";
    "rename column": "column";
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

export type ActionKind = keyof Target;

/** What an action needs beyond its fact. */
type Carries = SwapCarries &
  TypeCarries &
  DerivedCarries &
  ColumnCarries & {
    /** The renamed object's fact is the `from` catalog's, which already holds the renamed object. */
    "rename table": { readonly rename: TableRename };
    "rename column": { readonly rename: ColumnRename };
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
 * Which `pg_depend` walk finds the objects that block an action (ADR-0025): `drop` follows every
 * dependent transitively, `retype` reads the column's direct dependents as `ALTER COLUMN ... TYPE`
 * does, `remove` walks nothing but marks a generation expression the plan drops before its drops and
 * retypes, so their walks leave it out, `rename` runs its statement before the walks, so they name
 * what it renames as the plan does, and `none` scans nothing. A declared rename is `none`, since
 * the Shadow runs those before the diff. `rebuild` is no kind's walk: `scansOf` gives it to the drop
 * of a column the plan adds back, which walks as `drop` and also blocks on what would drop with the
 * column and not come back.
 */
export type Walk = "drop" | "retype" | "remove" | "rename" | "rebuild" | "none";

type Step<A extends ActionKind> = {
  readonly walk: Exclude<Walk, "rebuild">;
  /** Most steps read only their fact; a step that also needs what its action carries takes the action. */
  readonly render: (fact: FactOf<Target[A]>, catalogs: Catalogs, action: Action<A>) => string;
  /** Classified from the catalogs the action reads, never from the SQL it renders. */
  readonly hazards: (action: Action<A>, catalogs: Catalogs) => OrderedHazards;
};

export type Steps<K extends ActionKind = ActionKind> = { readonly [A in K]: Step<A> };
