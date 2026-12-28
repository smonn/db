import { nameWithSuffix } from "../../runtime/internal/index.ts";
import { parentOf, typeName, type Catalog, type Fact, type Key } from "../catalog/index.ts";
import type { Catalogs, ReplacedType, Swap, TypeFact, TypeFate } from "./plan.ts";
import type { FactOf } from "./statements.ts";

type Domain = FactOf<"domain">;

/** The fate of each enum and domain `from` holds. */
export function typeFates(catalogs: Catalogs): ReadonlyMap<Key, TypeFate> {
  const swaps = enumSwaps(catalogs);
  const replaced = replacedTypes(catalogs, swaps);
  const fates = new Map<Key, TypeFate>();
  for (const [key, before] of catalogs.from) {
    if (!isType(before)) continue;
    fates.set(
      key,
      swaps.get(key) ?? replaced.get(key) ?? fateUnderName(before, catalogs.to.get(key)),
    );
  }
  return fates;
}

function isType(fact: Fact | undefined): fact is TypeFact {
  return fact?.kind === "enum" || fact?.kind === "domain";
}

/** The fate of a type that never gives its name up to another while columns still use it. */
function fateUnderName(before: TypeFact, after: Fact | undefined): TypeFate {
  if (!isType(after)) return { fate: "dropped", before };
  if (before.kind === "enum" && after.kind === "enum") return { fate: "kept", before, after };
  if (before.kind === "domain" && after.kind === "domain") return domainFate(before, after);
  return { fate: "kind switched", before, after };
}

function domainFate(before: Domain, after: Domain): TypeFate {
  return before.payload.base === after.payload.base
    ? { fate: "kept", before, after }
    : { fate: "base changed", before, after };
}

function enumSwaps(catalogs: Catalogs): ReadonlyMap<Key, Swap> {
  const swaps = new Map<Key, Swap>();
  for (const [key, before] of catalogs.from) {
    const after = catalogs.to.get(key);
    if (before.kind !== "enum" || after?.kind !== "enum") continue;
    if (inOrder(before.payload.labels, after.payload.labels)) continue;
    swaps.set(key, {
      fate: "swapped",
      before,
      after,
      type: typeName(parentOf(catalogs.from, before).name, before.name),
      aside: asideName(before, [catalogs.from, catalogs.to], asidesBeside(before, [swaps])),
      removesLabel: before.payload.labels.some((label) => !after.payload.labels.includes(label)),
    });
  }
  return swaps;
}

function replacedTypes(
  catalogs: Catalogs,
  swaps: ReadonlyMap<Key, Swap>,
): ReadonlyMap<Key, ReplacedType> {
  const replaced = new Map<Key, ReplacedType>();
  for (const [key, before] of catalogs.from) {
    if (!isType(before) || catalogs.to.get(key)?.kind !== "table") continue;
    const chosen = asidesBeside(before, [swaps, replaced]);
    const aside = asideName(before, [catalogs.from, catalogs.to], chosen);
    replaced.set(key, { fate: "replaced", before, aside });
  }
  return replaced;
}

/** The asides chosen so far in the schema of `type`, since two long names can shorten to one. */
function asidesBeside(
  type: TypeFact,
  chosen: readonly ReadonlyMap<Key, Swap | ReplacedType>[],
): string[] {
  return chosen
    .flatMap((fates) => [...fates.values()])
    .filter(({ before }) => before.parent === type.parent)
    .map(({ aside }) => aside);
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
  type: TypeFact,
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
