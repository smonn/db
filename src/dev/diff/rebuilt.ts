import type { FactOf } from "./statements.ts";
import { keyAt, type Catalog, type Fact, type Key, unchangedFacts } from "../catalog/index.ts";
import type { Catalogs, Swap } from "./steps.ts";
import { enumSwaps, swapAmong } from "./enum-swap.ts";
import { readsOf, storageOf } from "./generation.ts";

type Column = FactOf<"column">;

/**
 * The columns `ALTER COLUMN` can't convert: Postgres can't make a plain column generated, switch
 * a column between stored and virtual, or drop the expression of a virtual one. A column that stays
 * generated rebuilds too when a column its expression reads drops, changes type, or rebuilds, since
 * Postgres refuses each under the expression. Keeps catalog order.
 */
export function rebuiltColumns(catalogs: Catalogs): ReadonlyMap<Key, Fact> {
  const columns = unchangedFacts(catalogs.from, catalogs.to, "column");
  const swaps = enumSwaps(catalogs);
  const keys = new Set<Key>();
  for (let grew = true; grew;) {
    grew = false;
    for (const [before, after] of columns) {
      const key = keyAt(after.parent, after.name);
      if (!keys.has(key) && needsRebuild(catalogs, swaps, [before, after], keys)) {
        keys.add(key);
        grew = true;
      }
    }
  }
  return new Map(
    columns
      .filter(([, after]) => keys.has(keyAt(after.parent, after.name)))
      .map(([, after]) => [keyAt(after.parent, after.name), after]),
  );
}

function needsRebuild(
  catalogs: Catalogs,
  swaps: ReadonlyMap<string, Swap>,
  [before, after]: [Column, Column],
  rebuilt: ReadonlySet<Key>,
): boolean {
  const was = storageOf(catalogs.from, before);
  const now = storageOf(catalogs.to, after);
  if (was !== now) return !(now === undefined && was === "stored");
  return readsOf(catalogs.from, before).some(
    (read) =>
      catalogs.to.get(read)?.kind !== "column" ||
      changesType(read, catalogs, swaps) ||
      rebuilt.has(read),
  );
}

/** Whether the column changes type, or keeps the name of an enum that swaps (ADR-0023). */
export function retyped(column: Key, catalogs: Catalogs): boolean {
  return changesType(column, catalogs, enumSwaps(catalogs));
}

function changesType(column: Key, catalogs: Catalogs, swaps: ReadonlyMap<string, Swap>): boolean {
  const before = catalogs.from.get(column);
  const after = catalogs.to.get(column);
  return (
    before?.kind === "column" &&
    after?.kind === "column" &&
    (before.payload.type !== after.payload.type ||
      swapAmong(swaps, after.payload.type) !== undefined)
  );
}

/**
 * `catalog` without the rebuilt columns, the facts under them, and the facts that name them, which
 * `columnsNamed` reads off each fact.
 */
export function without(
  catalog: Catalog,
  rebuilt: ReadonlyMap<Key, Fact>,
  columnsNamed: (fact: Fact) => readonly string[],
): Catalog {
  const columns = [...rebuilt.values()];
  const rebuiltKeys: ReadonlySet<Key | undefined> = new Set(rebuilt.keys());
  return new Map(
    [...catalog].filter(
      ([key, fact]) =>
        !rebuiltKeys.has(key) &&
        !rebuiltKeys.has(fact.parent) &&
        !columns.some(
          (column) => column.parent === fact.parent && columnsNamed(fact).includes(column.name),
        ),
    ),
  );
}
