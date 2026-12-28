import type { Catalog, Key, Rename } from "../catalog/index.ts";
import { columnFates } from "./column-fates.ts";
import type { Plan } from "./plan.ts";
import { typeFates } from "./type-fates.ts";

/** Decides what the migration from `from` to `to` does, for every consumer in `diff()` to read. */
export function planOf(from: Catalog, to: Catalog, renames: readonly Rename[] = []): Plan {
  const types = typeFates({ from, to });
  return { from, to, renames, types, columns: columnFates({ from, to }, types) };
}

/** Whether the column changes type in place, with a swap or without. */
export function retypes(plan: Plan, column: Key): boolean {
  const fate = plan.columns.get(column)?.fate;
  return fate === "retyped" || fate === "swapped";
}
