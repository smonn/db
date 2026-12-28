import type { FactOf } from "./statements.ts";
import {
  elementOf,
  keyAt,
  type Catalog,
  type Fact,
  type Key,
  unchangedFacts,
} from "../catalog/index.ts";
import type { Catalogs, Returning, Retype, Swap } from "./steps.ts";
import { enumRetypeUsing } from "./enums.ts";
import { readsOf, storageOf } from "./generation.ts";

type Column = FactOf<"column">;

/** The columns that change type, or keep the name of an enum that swaps (ADR-0023), by key. */
export function retypedColumns(
  { from, to }: Catalogs,
  swaps: ReadonlyMap<string, Swap>,
  enums: ReadonlySet<string>,
): ReadonlyMap<Key, Retype> {
  const retypes = new Map<Key, Retype>();
  for (const [before, after] of unchangedFacts(from, to, "column")) {
    const was = before.payload.type;
    const { type } = after.payload;
    const swap = swaps.get(elementOf(type) ?? type);
    const key = keyAt(after.parent, after.name);
    if (was !== type) {
      const using = enumRetypeUsing(after.name, was, type, enums);
      retypes.set(key, { kind: "alter type", before, using });
    } else if (swap !== undefined) {
      retypes.set(key, { kind: "swap retype", swap });
    }
  }
  return retypes;
}

/**
 * The columns `ALTER COLUMN` can't convert: Postgres can't make a plain column generated, switch
 * a column between stored and virtual, or drop the expression of a virtual one. A column that stays
 * generated rebuilds too when a column its expression reads drops, changes type, or rebuilds, since
 * Postgres refuses each under the expression, and so does one that stays stored under a retype with
 * `USING`, which Postgres rejects on a generated column. Keeps catalog order.
 */
export function rebuiltColumns(
  catalogs: Catalogs,
  retypes: ReadonlyMap<Key, Retype>,
): ReadonlyMap<Key, Returning> {
  const columns = unchangedFacts(catalogs.from, catalogs.to, "column");
  const keys = new Set<Key>();
  for (let grew = true; grew;) {
    grew = false;
    for (const [before, after] of columns) {
      const key = keyAt(after.parent, after.name);
      if (!keys.has(key) && needsRebuild(catalogs, retypes, [before, after], keys)) {
        keys.add(key);
        grew = true;
      }
    }
  }
  return new Map(
    columns
      .filter(([, after]) => keys.has(keyAt(after.parent, after.name)))
      .map(([, after]) => [
        keyAt(after.parent, after.name),
        { column: after, storage: storageOf(catalogs.to, after) },
      ]),
  );
}

function needsRebuild(
  catalogs: Catalogs,
  retypes: ReadonlyMap<Key, Retype>,
  [before, after]: [Column, Column],
  rebuilt: ReadonlySet<Key>,
): boolean {
  const was = storageOf(catalogs.from, before);
  const now = storageOf(catalogs.to, after);
  if (was !== now) return !(now === undefined && was === "stored");
  if (was === "stored" && needsUsing(retypes.get(keyAt(after.parent, after.name)))) return true;
  return readsOf(catalogs.from, before).some(
    (read) => catalogs.to.get(read)?.kind !== "column" || retypes.has(read) || rebuilt.has(read),
  );
}

function needsUsing(retype: Retype | undefined): boolean {
  return retype?.kind === "swap retype" || (retype?.kind === "alter type" && retype.using !== "");
}

/**
 * `catalog` without the rebuilt columns, the facts under them, and the facts that name them, which
 * `columnsNamed` reads off each fact.
 */
export function without(
  catalog: Catalog,
  rebuilt: ReadonlyMap<Key, Returning>,
  columnsNamed: (fact: Fact) => readonly string[],
): Catalog {
  const columns = [...rebuilt.values()].map(({ column }) => column);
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
