import type { FactOf } from "./statements.ts";
import {
  elementOf,
  qualified,
  TYPE_ARTICLES,
  unchangedFacts,
  type Catalog,
  type Fact,
} from "../catalog/index.ts";
import { withSwaps } from "./enum-swap.ts";
import { enumRetypeUsing, enumTypes } from "./enums.ts";
import { storageOf } from "./generation.ts";
import { rebuiltColumns } from "./rebuilt.ts";
import type { Catalogs, Compared } from "./steps.ts";

type Domain = Extract<Fact, { readonly kind: "domain" }>;

/** Where the refusal came from: the Shadow's diff, or the catch-up's diff of the Dev database. */
type Against = "shadow" | "dev";

/**
 * The refusal's message. The Shadow's diff wrote no file, so it names the migration to write by
 * hand. The Dev database's diff runs after the files are written, so it names no way out: the
 * catch-up's own error adds that the Dev database was left as it was and how to rebuild it.
 */
function refusal(against: Against, reason: string, byHand: string): string {
  return against === "shadow" ? `${reason}. Generate wrote no migration: ${byHand}` : reason;
}

/**
 * Refuses the type changes no migration generate writes can make: a name that switches between
 * an enum and a domain, a domain's changed base type, an enum swap under a domain that stays
 * (ADR-0023), and a retype with `USING` of a stored generated column. A hand edit is the way
 * through, so the Shadow diff calls this only without one. `against` names the diff that refused,
 * which changes how the message ends.
 */
export function refuseTypeChanges(catalogs: Catalogs, against: Against = "shadow"): void {
  const staying: Domain[] = [];
  for (const [key, before] of catalogs.from) {
    const after = catalogs.to.get(key);
    if (after === undefined) continue;
    refuseKindSwitch(before, after, catalogs.from, against);
    if (before.kind === "domain" && after.kind === "domain") {
      refuseNewBase(before, after, catalogs, against);
      staying.push(before);
    }
  }
  const compared = withSwaps(catalogs);
  refuseSwapUnderDomains(compared, staying, against);
  const stored = storedThroughout(compared);
  refuseSwapUnderGeneratedColumns(compared, stored, against);
  refuseUsingOnGeneratedColumns(catalogs, stored, against);
}

function isType(kind: Fact["kind"]): kind is keyof typeof TYPE_ARTICLES {
  return Object.hasOwn(TYPE_ARTICLES, kind);
}

/**
 * The new type is created in "create or alter schema or type" and the old one drops in "drop type",
 * so their names would clash. A replaced-type aside would free the name, but each column of the
 * type keeps its spelling, so nothing retypes it before the aside drops (#604).
 */
function refuseKindSwitch(before: Fact, after: Fact, from: Catalog, against: Against): void {
  if (!isType(before.kind) || !isType(after.kind) || before.kind === after.kind) return;
  const now = TYPE_ARTICLES[after.kind];
  throw new Error(
    refusal(
      against,
      `Generate can't replace the ${before.kind} ${qualified(before, from)} with ${now} of the same name in one migration: each column of the type keeps the name, so it would need a retype through text that generate writes only for an enum whose labels change`,
      `remove the ${before.kind} from the Definition and commit that migration, then add the ${after.kind}.`,
    ),
  );
}

function refuseNewBase(before: Domain, after: Domain, { from }: Catalogs, against: Against): void {
  if (before.payload.base === after.payload.base) return;
  throw new Error(
    refusal(
      against,
      `Generate can't change the base type of the domain ${qualified(before, from)} from ${before.payload.base} to ${after.payload.base}: Postgres has no ALTER DOMAIN for it`,
      `write this one by hand, retyping each column off the domain, dropping it, and creating it again over the new base, or give the new domain another name.`,
    ),
  );
}

/**
 * Postgres can't move a domain to another base type, so a domain on a swapped enum keeps the old
 * type from dropping. A domain that drops in the same migration goes before the old type does.
 * `staying` holds the domains both catalogs have, as `from` has them.
 */
function refuseSwapUnderDomains(
  catalogs: Compared,
  staying: readonly Domain[],
  against: Against,
): void {
  for (const [type, { before }] of catalogs.swaps) {
    const domains = staying.filter((domain) => domain.payload.base === type);
    if (domains.length === 0) continue;
    throw new Error(
      refusal(
        against,
        `Generate can't remove or reorder a label of the enum ${qualified(before, catalogs.from)} while a domain depends on it: ${domains.map((fact) => qualified(fact, catalogs.from)).join(", ")}. Postgres can't move a domain to a new type, so the swap couldn't drop the old one`,
        `write this one by hand, dropping each domain before the swap and creating it again after, or drop the domains in an earlier migration.`,
      ),
    );
  }
}

type Column = FactOf<"column">;
type StoredColumn = [before: Column, after: Column];

/**
 * Each column both catalogs hold as stored generated, as `from` and as `to` have it, that the diff
 * doesn't rebuild. Postgres rejects `USING` on such a column, so it can't take a retype that needs
 * one; a column the Definition makes plain loses its expression first.
 */
function storedThroughout(catalogs: Compared): StoredColumn[] {
  const { from, to } = catalogs;
  const rebuilt = new Set(rebuiltColumns(catalogs).values());
  return unchangedFacts(from, to, "column").filter(
    ([before, after]) => !rebuilt.has(after) && isStored(from, before) && isStored(to, after),
  );
}

/**
 * The swap retypes with `USING`. A column the diff rebuilds, such as one that reads a column the
 * swap retypes, drops and is added back around it, so only one it keeps is in the way.
 */
function refuseSwapUnderGeneratedColumns(
  catalogs: Compared,
  stored: readonly StoredColumn[],
  against: Against,
): void {
  const { from, swaps } = catalogs;
  for (const [type, { before }] of swaps) {
    const columns = stored
      .filter(([column, after]) => holds(column.payload.type, after.payload.type, type))
      .map(([column]) => column);
    if (columns.length === 0) continue;
    throw new Error(
      refusal(
        against,
        `Generate can't remove or reorder a label of the enum ${qualified(before, from)} while a stored generated column has its type: ${columns.map((column) => qualified(column, from)).join(", ")}. Postgres can't retype a generated column with USING, which the swap needs`,
        `write this one by hand, dropping each column before the swap and adding it again after, or drop the columns in an earlier migration.`,
      ),
    );
  }
}

/** A retype to an enum writes `USING`, as the swap does (#603). */
function refuseUsingOnGeneratedColumns(
  catalogs: Catalogs,
  stored: readonly StoredColumn[],
  against: Against,
): void {
  const { from, to } = catalogs;
  const enums = enumTypes(from, to);
  for (const [before, after] of stored) {
    const was = before.payload.type;
    const now = after.payload.type;
    if (was === now || enumRetypeUsing(after.name, was, now, enums) === "") continue;
    throw new Error(
      refusal(
        against,
        `Generate can't retype the stored generated column ${qualified(before, from)} from ${was} to ${now}: Postgres can't retype a generated column with USING, which a retype to an enum needs`,
        `write this one by hand, dropping the column and adding it again with its new type, or drop it in an earlier migration.`,
      ),
    );
  }
}

/** Whether a column keeps its type, which is `type` or an array of it. */
function holds(before: string, after: string, type: string): boolean {
  return before === after && (elementOf(before) ?? before) === type;
}

function isStored(catalog: Catalog, column: Fact): boolean {
  return storageOf(catalog, column) === "stored";
}
