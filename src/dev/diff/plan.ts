import type { Catalog, Key, Rename } from "../catalog/index.ts";
import type { FactOf } from "./statements.ts";

export type Catalogs = { readonly from: Catalog; readonly to: Catalog };

/**
 * What the migration does to each type and column `from` holds, decided once per `diff()` by
 * `planOf`. The SQL, Hazards, scans, and refusals each read the fate here rather than work it out
 * from the catalogs again. A type or column only `to` holds has no fate: it is created.
 */
export type Plan = Catalogs & {
  /** The declared renames that ran before `from` was read, which open the SQL. */
  readonly renames: readonly Rename[];
  /** Keeps the order of `from`, as `columns` does. */
  readonly types: ReadonlyMap<Key, TypeFate>;
  readonly columns: ReadonlyMap<Key, ColumnFate>;
};

/** A fact both catalogs hold, as each has it. */
export type Pair<F> = { readonly before: F; readonly after: F };

export type TypeFact = FactOf<"enum" | "domain">;

export type TypeFate = KeptType | Swap | ReplacedType | RefusedType | DroppedType;

type DroppedType = { readonly fate: "dropped"; readonly before: TypeFact };

/** Alters in place, if at all: a new label, a domain's default or NOT NULL. */
type KeptType = { readonly fate: "kept" } & (Pair<FactOf<"enum">> | Pair<FactOf<"domain">>);

/**
 * An enum whose labels `ADD VALUE` can't reach, since one was removed or moved: the old type
 * renames to `aside`, a new one takes its name, and each column using it retypes (ADR-0023).
 */
export type Swap = Pair<FactOf<"enum">> & {
  readonly fate: "swapped";
  /** The enum's name as a column's `type` spells it. */
  readonly type: string;
  /** The name the old type takes while its columns move to the new one. */
  readonly aside: string;
  /** Whether a label is gone, so a row holding it can't convert. */
  readonly removesLabel: boolean;
};

/**
 * An enum or domain that a table of the same name replaces. A table and a type share one pool of
 * names, so the table can't be created while the type holds the name, and the type can't drop
 * while a column still uses it. The type renames to `aside` first and drops last, as in a swap.
 */
export type ReplacedType = {
  readonly fate: "replaced";
  readonly before: TypeFact;
  readonly aside: string;
};

/** No migration generate writes makes the change: an enum turned domain or back, or a new base. */
type RefusedType =
  | ({ readonly fate: "kind switched" } & Pair<TypeFact>)
  | ({ readonly fate: "base changed" } & Pair<FactOf<"domain">>);

type Column = FactOf<"column">;

export type ColumnFate = KeptColumn | Retype | SwappedColumn | RebuiltColumn | DroppedColumn;

type DroppedColumn = { readonly fate: "dropped"; readonly before: Column };

/** Keeps its type. Its attributes, such as NOT NULL or its default, may still change. */
type KeptColumn = { readonly fate: "kept" } & Pair<Column>;

/** Changes its type in place. */
export type Retype = Pair<Column> & {
  readonly fate: "retyped";
  /** Whether no implicit cast reaches the new type, so the statement casts through text. */
  readonly throughText: boolean;
};

/** Keeps the name of an enum that swaps, or of its array, so it moves to the new type in place. */
type SwappedColumn = Pair<Column> & { readonly fate: "swapped"; readonly swap: Swap };

/** Drops and is added back, with what it holds and the keys, indexes, and foreign keys on it. */
type RebuiltColumn = Pair<Column> & {
  readonly fate: "rebuilt";
  /** Whether it was and stays generated, so its values recompute and the drop loses none. */
  readonly recomputes: boolean;
};
