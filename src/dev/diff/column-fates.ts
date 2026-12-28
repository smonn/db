import { elementOf, type Key } from "../catalog/index.ts";
import { castsThroughText, enumTypes } from "./enums.ts";
import { readsOf, storageOf } from "./generation.ts";
import type { Catalogs, ColumnFate, Pair, TypeFate } from "./plan.ts";
import type { FactOf } from "./statements.ts";

type Column = FactOf<"column">;
type InPlace = Extract<ColumnFate, { readonly fate: "kept" | "retyped" | "swapped" }>;

/** The fate of each column `from` holds, given what happens to the types. */
export function columnFates(
  catalogs: Catalogs,
  types: ReadonlyMap<Key, TypeFate>,
): ReadonlyMap<Key, ColumnFate> {
  const { from, to } = catalogs;
  const typeChange = typeChanges(catalogs, types);
  const fates = new Map<Key, ColumnFate>();
  for (const [key, before] of from) {
    if (before.kind !== "column") continue;
    const after = to.get(key);
    if (after?.kind !== "column") fates.set(key, { fate: "dropped", before });
    else if (switchesStorage(before, after, catalogs))
      fates.set(key, rebuild(before, after, catalogs));
    else fates.set(key, rebuildOverUsing(typeChange(before, after), catalogs));
  }
  rebuildReaders(fates, catalogs);
  return fates;
}

/** What the types alone make of a column both catalogs hold. */
function typeChanges(
  { from, to }: Catalogs,
  types: ReadonlyMap<Key, TypeFate>,
): (before: Column, after: Column) => InPlace {
  const swaps = new Map(
    [...types.values()]
      .filter((fate) => fate.fate === "swapped")
      .map((swap) => [swap.type, swap] as const),
  );
  const enums = enumTypes(from, to);
  return (before, after) => {
    const { type } = after.payload;
    if (before.payload.type !== type) {
      const throughText = castsThroughText(before.payload.type, type, enums);
      return { fate: "retyped", before, after, throughText };
    }
    const swap = swaps.get(elementOf(type) ?? type);
    return swap === undefined
      ? { fate: "kept", before, after }
      : { fate: "swapped", before, after, swap };
  };
}

/**
 * `fate`, or a rebuild when it retypes a column that stays stored generated with `USING`, which
 * Postgres rejects there. Its values recompute, so the drop loses none.
 */
function rebuildOverUsing(fate: InPlace, catalogs: Catalogs): ColumnFate {
  const casts = fate.fate === "swapped" || (fate.fate === "retyped" && fate.throughText);
  const { before, after } = fate;
  return casts &&
    storageOf(catalogs.from, before) === "stored" &&
    storageOf(catalogs.to, after) === "stored"
    ? rebuild(before, after, catalogs)
    : fate;
}

/**
 * Whether `ALTER COLUMN` can't convert how the column computes: Postgres can't make a plain column
 * generated, switch one between stored and virtual, or drop the expression of a virtual one.
 */
function switchesStorage(before: Column, after: Column, { from, to }: Catalogs): boolean {
  const was = storageOf(from, before);
  const now = storageOf(to, after);
  return was !== now && !(was === "stored" && now === undefined);
}

function rebuild(before: Column, after: Column, { from, to }: Catalogs): ColumnFate {
  const recomputes = storageOf(from, before) !== undefined && storageOf(to, after) !== undefined;
  return { fate: "rebuilt", before, after, recomputes };
}

/**
 * Rebuilds each column that stays generated and reads one that drops, changes type, or rebuilds,
 * since Postgres refuses each under the expression, until no rebuild reaches another.
 */
function rebuildReaders(fates: Map<Key, ColumnFate>, catalogs: Catalogs): void {
  for (let grew = true; grew;) {
    grew = false;
    for (const [key, fate] of fates) {
      if (fate.fate === "dropped" || fate.fate === "rebuilt") continue;
      if (!readsMovedColumn(fate, fates, catalogs)) continue;
      fates.set(key, rebuild(fate.before, fate.after, catalogs));
      grew = true;
    }
  }
}

/** Whether the column stays generated and reads a column that doesn't stay as it is. */
function readsMovedColumn(
  { before, after }: Pair<Column>,
  fates: ReadonlyMap<Key, ColumnFate>,
  { from, to }: Catalogs,
): boolean {
  return (
    storageOf(to, after) !== undefined &&
    readsOf(from, before).some((read) => fates.get(read)?.fate !== "kept")
  );
}
