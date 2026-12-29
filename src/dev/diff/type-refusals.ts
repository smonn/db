import type { FactOf } from "./statements.ts";
import {
  elementOf,
  qualified,
  TYPE_ARTICLES,
  unchangedFacts,
  type Catalog,
  type Fact,
  type Key,
} from "../catalog/index.ts";
import { storageOf } from "./generation.ts";
import type { Action, Catalogs, Compared } from "./steps.ts";

type Domain = Extract<Fact, { readonly kind: "domain" }>;

/** A type change no migration generate writes can make, so a hand edit is the way through. */
export type Refusal = {
  /** What generate can't do and why, with no final period, so the caller ends the message. */
  readonly reason: string;
  /** The migration to write by hand. */
  readonly byHand: string;
};

/**
 * The type changes the diff's SQL can't make: a name that switches between an enum and a domain, a
 * domain's changed base type, an enum swap under a domain that stays (ADR-0023), and a retype with
 * `USING` of a stored generated column. `actions` is the diff's plan, and `rebuilt` holds the
 * columns it drops and adds back. Generate reports the first, so their order is the order of
 * precedence.
 */
export function typeRefusals(
  catalogs: Compared,
  actions: readonly Action[],
  rebuilt: ReadonlyMap<Key, Fact>,
): Refusal[] {
  const ownChanges: Refusal[] = [];
  const staying: Domain[] = [];
  for (const [key, before] of catalogs.from) {
    const after = catalogs.to.get(key);
    if (after === undefined) continue;
    ownChanges.push(...kindSwitch(before, after, catalogs.from));
    if (before.kind === "domain" && after.kind === "domain") {
      ownChanges.push(...newBase(before, after, catalogs));
      staying.push(before);
    }
  }
  const stored = storedThroughout(catalogs, rebuilt);
  return [
    ...ownChanges,
    ...swapsUnderDomains(catalogs, staying),
    ...swapsUnderGeneratedColumns(catalogs, stored),
    ...usingOnGeneratedColumns(catalogs, stored, actions),
  ];
}

function isType(kind: Fact["kind"]): kind is keyof typeof TYPE_ARTICLES {
  return Object.hasOwn(TYPE_ARTICLES, kind);
}

/**
 * The new type is created in "create or alter schema or type" and the old one drops in "drop type",
 * so their names would clash. A replaced-type aside would free the name, but each column of the
 * type keeps its spelling, so nothing retypes it before the aside drops (#604).
 */
function kindSwitch(before: Fact, after: Fact, from: Catalog): Refusal[] {
  if (!isType(before.kind) || !isType(after.kind) || before.kind === after.kind) return [];
  const now = TYPE_ARTICLES[after.kind];
  return [
    {
      reason: `Generate can't replace the ${before.kind} ${qualified(before, from)} with ${now} of the same name in one migration: each column of the type keeps the name, so it would need a retype through text that generate writes only for an enum whose labels change`,
      byHand: `remove the ${before.kind} from the Definition and commit that migration, then add the ${after.kind}.`,
    },
  ];
}

function newBase(before: Domain, after: Domain, { from }: Catalogs): Refusal[] {
  if (before.payload.base === after.payload.base) return [];
  return [
    {
      reason: `Generate can't change the base type of the domain ${qualified(before, from)} from ${before.payload.base} to ${after.payload.base}: Postgres has no ALTER DOMAIN for it`,
      byHand: `write this one by hand, retyping each column off the domain, dropping it, and creating it again over the new base, or give the new domain another name.`,
    },
  ];
}

/**
 * Postgres can't move a domain to another base type, so a domain on a swapped enum keeps the old
 * type from dropping. A domain that drops in the same migration goes before the old type does.
 * `staying` holds the domains both catalogs have, as `from` has them.
 */
function swapsUnderDomains({ from, swaps }: Compared, staying: readonly Domain[]): Refusal[] {
  return [...swaps].flatMap(([type, { before }]) => {
    const domains = staying.filter((domain) => domain.payload.base === type);
    if (domains.length === 0) return [];
    return [
      {
        reason: `Generate can't remove or reorder a label of the enum ${qualified(before, from)} while a domain depends on it: ${domains.map((fact) => qualified(fact, from)).join(", ")}. Postgres can't move a domain to a new type, so the swap couldn't drop the old one`,
        byHand: `write this one by hand, dropping each domain before the swap and creating it again after, or drop the domains in an earlier migration.`,
      },
    ];
  });
}

type Column = FactOf<"column">;
type StoredColumn = [before: Column, after: Column];

/**
 * Each column both catalogs hold as stored generated, as `from` and as `to` have it, that the diff
 * doesn't rebuild. Postgres rejects `USING` on such a column, so it can't take a retype that needs
 * one; a column the Definition makes plain loses its expression first.
 */
function storedThroughout({ from, to }: Catalogs, rebuilt: ReadonlyMap<Key, Fact>): StoredColumn[] {
  const addedBack = new Set(rebuilt.values());
  return unchangedFacts(from, to, "column").filter(
    ([before, after]) => !addedBack.has(after) && isStored(from, before) && isStored(to, after),
  );
}

/**
 * The swap retypes with `USING`. A column the diff rebuilds, such as one that reads a column the
 * swap retypes, drops and is added back around it, so only one it keeps is in the way.
 */
function swapsUnderGeneratedColumns(
  { from, swaps }: Compared,
  stored: readonly StoredColumn[],
): Refusal[] {
  return [...swaps].flatMap(([type, { before }]) => {
    const columns = stored
      .filter(([column, after]) => holds(column.payload.type, after.payload.type, type))
      .map(([column]) => column);
    if (columns.length === 0) return [];
    return [
      {
        reason: `Generate can't remove or reorder a label of the enum ${qualified(before, from)} while a stored generated column has its type: ${columns.map((column) => qualified(column, from)).join(", ")}. Postgres can't retype a generated column with USING, which the swap needs`,
        byHand: `write this one by hand, dropping each column before the swap and adding it again after, or drop the columns in an earlier migration.`,
      },
    ];
  });
}

/** A retype to an enum writes `USING`, as the swap does (#603). */
function usingOnGeneratedColumns(
  { from }: Catalogs,
  stored: readonly StoredColumn[],
  actions: readonly Action[],
): Refusal[] {
  const casting = actions.filter((action) => action.kind === "alter type" && action.retype.using);
  const cast = new Set<Fact>(casting.map((action) => action.fact));
  return stored.flatMap(([before, after]) => {
    if (!cast.has(after)) return [];
    return [
      {
        reason: `Generate can't retype the stored generated column ${qualified(before, from)} from ${before.payload.type} to ${after.payload.type}: Postgres can't retype a generated column with USING, which a retype to an enum needs`,
        byHand: `write this one by hand, dropping the column and adding it again with its new type, or drop it in an earlier migration.`,
      },
    ];
  });
}

/** Whether a column keeps its type, which is `type` or an array of it. */
function holds(before: string, after: string, type: string): boolean {
  return before === after && (elementOf(before) ?? before) === type;
}

function isStored(catalog: Catalog, column: Fact): boolean {
  return storageOf(catalog, column) === "stored";
}
