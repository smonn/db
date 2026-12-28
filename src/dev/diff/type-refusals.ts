import { qualified, TYPE_ARTICLES } from "../catalog/index.ts";
import type { Plan, Swap, TypeFate } from "./plan.ts";

/**
 * A type change no migration generate writes can make. A hand edit is the way through, so generate
 * ignores the refusals of a diff it doesn't write.
 */
export type Refusal = {
  readonly reason: string;
  /** The migration to write by hand instead, for a caller that has written no file yet. */
  readonly byHand: string;
};

/**
 * Refuses a name that switches between an enum and a domain, a domain's changed base type, and an
 * enum swap under a domain that stays (ADR-0023).
 */
export function refusalsOf(plan: Plan): Refusal[] {
  const types = [...plan.types.values()];
  const swaps = types.filter((fate) => fate.fate === "swapped");
  return [
    ...types.flatMap((fate) => refusedType(fate, plan)),
    ...swaps.flatMap((swap) => swapUnderDomains(swap, types, plan)),
  ];
}

/**
 * On a kind switch, the new type is created in "create or alter schema or type" and the old one
 * drops in "drop type", so their names would clash. A replaced-type aside would free the name, but
 * each column of the type keeps its spelling, so nothing retypes it before the aside drops (#604).
 */
function refusedType(fate: TypeFate, { from }: Plan): Refusal[] {
  if (fate.fate === "kind switched") {
    const { before, after } = fate;
    return [
      {
        reason: `Generate can't replace the ${before.kind} ${qualified(before, from)} with ${TYPE_ARTICLES[after.kind]} of the same name in one migration: each column of the type keeps the name, so it would need a retype through text that generate writes only for an enum whose labels change`,
        byHand: `remove the ${before.kind} from the Definition and commit that migration, then add the ${after.kind}.`,
      },
    ];
  }
  if (fate.fate === "base changed") {
    const { before, after } = fate;
    return [
      {
        reason: `Generate can't change the base type of the domain ${qualified(before, from)} from ${before.payload.base} to ${after.payload.base}: Postgres has no ALTER DOMAIN for it`,
        byHand: `write this one by hand, retyping each column off the domain, dropping it, and creating it again over the new base, or give the new domain another name.`,
      },
    ];
  }
  return [];
}

/**
 * Postgres can't move a domain to another base type, so a domain on a swapped enum keeps the old
 * type from dropping. A domain that drops in the same migration goes before the old type does.
 */
function swapUnderDomains(swap: Swap, types: readonly TypeFate[], { from }: Plan): Refusal[] {
  const domains = types
    .filter((fate) => fate.fate === "kept" || fate.fate === "base changed")
    .map(({ before }) => before)
    .filter((type) => type.kind === "domain")
    .filter((domain) => domain.payload.base === swap.type);
  if (domains.length === 0) return [];
  return [
    {
      reason: `Generate can't remove or reorder a label of the enum ${qualified(swap.before, from)} while a domain depends on it: ${domains.map((fact) => qualified(fact, from)).join(", ")}. Postgres can't move a domain to a new type, so the swap couldn't drop the old one`,
      byHand: `write this one by hand, dropping each domain before the swap and creating it again after, or drop the domains in an earlier migration.`,
    },
  ];
}
