import type { Catalog, Fact } from "../catalog/index.ts";
import type { OrderedHazards } from "./hazards.ts";
import type { FactOf } from "./statements.ts";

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

/** One action kind declared whole: the fact it acts on, what else it carries, its walk, SQL, and Hazards. */
export type Step<F extends Fact["kind"], C = unknown> = {
  readonly walk: Exclude<Walk, "rebuild">;
  readonly render: (
    fact: FactOf<F>,
    catalogs: Catalogs,
    action: { readonly fact: FactOf<F> } & C,
  ) => string;
  readonly hazards: (
    action: { readonly fact: FactOf<F> } & C,
    catalogs: Catalogs,
  ) => OrderedHazards;
  /** Type only: lets `Action` read the fact kind and the carried fields back. */
  readonly "~action"?: { readonly fact: F; readonly carries: C };
};

export function step<F extends Fact["kind"], C = unknown>(declared: Step<F, C>): Step<F, C> {
  return declared;
}
