import { keyAt, qualified, TYPE_ARTICLES, type Catalog, type Key } from "../catalog/index.ts";
import type { Action, Catalogs, Swap } from "./steps.ts";

/** A change no migration generate writes can make, so a hand edit is the way through. */
export type Refusal = {
  /** What generate can't do and why, with no final period, so a caller can word the ending. */
  readonly reason: string;
  /** The migration to write by hand, for a caller that has written no file yet. */
  readonly byHand: string;
};

/**
 * The type changes among `actions` that no migration generate writes can make: a name that
 * switches between an enum and a domain, a domain's changed base type, and an enum swap under a
 * domain that stays (ADR-0023).
 */
export function refusalsOf(actions: readonly Action[], catalogs: Catalogs): Refusal[] {
  const ordered = inFromOrder(actions, catalogs.from);
  return [
    ...ordered.flatMap((action) => typeRefusal(action, catalogs) ?? []),
    ...ordered.flatMap((action) =>
      action.kind === "rename enum aside" ? (swapUnderDomains(action.swap, catalogs) ?? []) : [],
    ),
  ];
}

/** Drops come from the `from` catalog's pass and alters from `to`'s, so the two interleave here. */
function inFromOrder(actions: readonly Action[], from: Catalog): Action[] {
  const places = new Map<Key, number>([...from.keys()].map((key, place) => [key, place]));
  const placeOf = ({ fact }: Action): number =>
    (fact.parent === undefined ? undefined : places.get(keyAt(fact.parent, fact.name))) ?? 0;
  return actions.toSorted((a, b) => placeOf(a) - placeOf(b));
}

function typeRefusal(action: Action, { from }: Catalogs): Refusal | undefined {
  if (action.kind === "drop enum" || action.kind === "drop domain") return kindSwitch(action, from);
  return action.kind === "alter domain base" ? newBase(action, from) : undefined;
}

/**
 * The new type is created in "create or alter schema or type" and the old one drops in "drop type",
 * so their names would clash. A replaced-type aside would free the name, but each column of the
 * type keeps its spelling, so nothing retypes it before the aside drops (#604).
 */
function kindSwitch(
  { fact, becomes }: Action<"drop enum" | "drop domain">,
  from: Catalog,
): Refusal | undefined {
  if (becomes === undefined) return undefined;
  return {
    reason: `Generate can't replace the ${fact.kind} ${qualified(fact, from)} with ${TYPE_ARTICLES[becomes.kind]} of the same name in one migration: each column of the type keeps the name, so it would need a retype through text that generate writes only for an enum whose labels change`,
    byHand: `remove the ${fact.kind} from the Definition and commit that migration, then add the ${becomes.kind}.`,
  };
}

function newBase({ before, fact }: Action<"alter domain base">, from: Catalog): Refusal {
  return {
    reason: `Generate can't change the base type of the domain ${qualified(before, from)} from ${before.payload.base} to ${fact.payload.base}: Postgres has no ALTER DOMAIN for it`,
    byHand: `write this one by hand, retyping each column off the domain, dropping it, and creating it again over the new base, or give the new domain another name.`,
  };
}

/**
 * Postgres can't move a domain to another base type, so a domain on a swapped enum keeps the old
 * type from dropping. A domain that drops in the same migration goes before the old type does.
 */
function swapUnderDomains({ before, domains }: Swap, { from }: Catalogs): Refusal | undefined {
  if (domains.length === 0) return undefined;
  return {
    reason: `Generate can't remove or reorder a label of the enum ${qualified(before, from)} while a domain depends on it: ${domains.map((fact) => qualified(fact, from)).join(", ")}. Postgres can't move a domain to a new type, so the swap couldn't drop the old one`,
    byHand: `write this one by hand, dropping each domain before the swap and creating it again after, or drop the domains in an earlier migration.`,
  };
}
