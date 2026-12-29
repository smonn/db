import { nameWithSuffix, quoteIdentifier } from "../../runtime/internal/index.ts";
import { elementOf, parentOf, typeName, type Catalog, type Key } from "../catalog/index.ts";
import { REWRITE } from "./hazards.ts";
import { alterColumn, type FactOf } from "./statements.ts";
import type { Catalogs, Compared, Steps, Swap, SwapTarget } from "./steps.ts";

type EnumFact = FactOf<"enum">;

/** The enum swaps between two catalogs, keyed by the type's name as a column's `type` spells it. */
export function enumSwaps(catalogs: Catalogs): ReadonlyMap<string, Swap> {
  const swaps = new Map<string, Swap>();
  for (const [key, before] of catalogs.from) {
    const after = catalogs.to.get(key);
    if (before.kind !== "enum" || after?.kind !== "enum") continue;
    if (inOrder(before.payload.labels, after.payload.labels)) continue;
    // Two long names can shorten to one aside, so each swap also avoids the asides chosen before it.
    const chosen = [...swaps.values()]
      .filter((swap) => swap.before.parent === before.parent)
      .map((swap) => swap.aside);
    swaps.set(typeName(parentOf(catalogs.from, before).name, before.name), {
      before,
      after,
      aside: asideName(before, [catalogs.from, catalogs.to], chosen),
      removesLabel: before.payload.labels.some((label) => !after.payload.labels.includes(label)),
    });
  }
  return swaps;
}

export function withSwaps(catalogs: Catalogs): Compared {
  return { ...catalogs, swaps: enumSwaps(catalogs) };
}

/** The swap of the enum `before`, or `undefined` when `ADD VALUE` reaches its new labels. */
export function enumSwap(before: EnumFact, { from, swaps }: Compared): Swap | undefined {
  return swaps.get(typeName(parentOf(from, before).name, before.name));
}

/** The swap that retypes a column of `type`, an enum or an array of one, if any. */
export function swapOf(type: string, swaps: ReadonlyMap<string, Swap>): Swap | undefined {
  return swaps.get(elementOf(type) ?? type);
}

/** Whether `labels` keep their relative order in `next`, so `ADD VALUE` can reach it. */
function inOrder(labels: readonly string[], next: readonly string[]): boolean {
  let position = 0;
  for (const label of next) if (label === labels[position]) position += 1;
  return position === labels.length;
}

/**
 * `<name>_old`, or `_old1`, `_old2`, and on while a table or type in the schema or a `chosen`
 * aside takes it, cut to fit Postgres's limit.
 */
export function asideName(
  type: FactOf<"enum" | "domain">,
  catalogs: readonly Catalog[],
  chosen: readonly string[],
): string {
  const taken = new Set([
    ...catalogs.flatMap((catalog) => namesUnder(catalog, type.parent)),
    ...chosen,
  ]);
  for (let attempt = 0; ; attempt += 1) {
    const suffix = attempt === 0 ? "_old" : `_old${attempt}`;
    const candidate = nameWithSuffix(type.name, suffix);
    if (!taken.has(candidate)) return candidate;
  }
}

function namesUnder(catalog: Catalog, schema: Key): readonly string[] {
  return [...catalog.values()].filter((fact) => fact.parent === schema).map((fact) => fact.name);
}

/** The retype of a swap. Type steps rename and drop the old type; `create enum` makes the new one. */
export const SWAP_STEPS: Steps<keyof SwapTarget> = {
  // No cast joins two enums, but text reaches both. An `alter type` to an enum writes the same cast.
  "swap retype": {
    render: (column, { to }) => {
      const { type } = column.payload;
      return `${alterColumn(column, to)} type ${type} using ${quoteIdentifier(column.name)}::text::${type};`;
    },
    // A row holding a removed label fails the statement, but ADR-0023 flags it as data loss.
    hazards: ({ swap }) => (swap.removesLabel ? ["data_loss", ...REWRITE] : REWRITE),
  },
};
