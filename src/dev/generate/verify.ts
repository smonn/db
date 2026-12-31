import { UnmodeledBlockerError } from "../../runtime/errors/index.ts";
import { splitCurrentHeader, type TrackingSchema } from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import {
  arePayloadsEqual,
  qualified,
  type Catalog,
  type Fact,
  type Key,
  type Rename,
} from "../catalog/index.ts";
import type { Scan } from "../diff/index.ts";
import { introspect } from "../introspect/index.ts";
import { unmodeledBlockers } from "./blockers.ts";
import { withRollback } from "./rollback.ts";
import { explainShadowError } from "./shadow-errors.ts";

export async function refuseShadowBlockers(
  shadow: Driver,
  renames: readonly Rename[],
  scans: readonly Scan[],
): Promise<void> {
  const blockers = await withRollback(shadow, (tx) => unmodeledBlockers(tx, renames, scans));
  if (blockers !== undefined) throw new UnmodeledBlockerError(blockers);
}

/**
 * Applies the Current migration to the Shadow database and refuses, naming each remaining
 * difference, unless the Shadow then matches the Definition database's catalog (ADR-0013).
 */
export async function verifyInShadow(
  shadow: Driver,
  sql: string,
  definition: Catalog,
  tracking: TrackingSchema,
): Promise<ShadowAfter> {
  const after = await leftoverAfter(shadow, sql, definition, { tracking });
  if (after.leftover !== undefined) throw new Error(after.leftover);
  return after;
}

export type ShadowAfter = {
  /** The Shadow's catalog with the Current migration applied. */
  readonly shadow: Catalog;
  /** The Definition with the Shadow's default volatility, when any differs. */
  readonly resolved: Catalog | undefined;
  /** The message naming each remaining difference from the Definition, if any is left. */
  readonly leftover: string | undefined;
};

/** Applies the Current migration to the Shadow database, throwing on a SQL error. */
export async function leftoverAfter(
  shadow: Driver,
  sql: string,
  definition: Catalog,
  context: { readonly tracking: TrackingSchema; readonly handEdited?: boolean },
): Promise<ShadowAfter> {
  const { noTransaction } = splitCurrentHeader(sql);
  try {
    // Outside a transaction only for a no-transaction hand edit, so a statement that needs that
    // fails here, as it would in `migrate` and `reset`, unless the edit says so (ADR-0020).
    await (noTransaction ? shadow.execute(sql) : shadow.transaction((tx) => tx.execute(sql)));
  } catch (error) {
    throw explainShadowError(error, { handEdited: context.handEdited, noTransaction });
  }
  return compare(await introspect(shadow, context.tracking), definition);
}

function compare(shadow: Catalog, definition: Catalog): ShadowAfter {
  const lines: string[] = [];
  let resolved: Map<Key, Fact> | undefined;
  for (const [key, fact] of shadow) {
    const wanted = definition.get(key);
    if (wanted === undefined) {
      lines.push(`${describe(fact, shadow)} is only in the Shadow database`);
      continue;
    }
    if (arePayloadsEqual(fact.payload, wanted.payload)) continue;
    if (arePayloadsEqual(schemaPayload(fact), schemaPayload(wanted))) {
      resolved ??= new Map(definition);
      resolved.set(key, fact);
    } else {
      lines.push(
        `${describe(fact, shadow)} is ${JSON.stringify(fact.payload)} in the Shadow database and ${JSON.stringify(wanted.payload)} in the Definition database`,
      );
    }
  }
  return { shadow, resolved, leftover: leftover(lines, shadow, definition) };
}

function schemaPayload(fact: Fact): object | string {
  if (fact.kind === "domain") {
    const { defaultVolatile: _defaultVolatile, ...payload } = fact.payload;
    return payload;
  }
  return fact.kind === "default" ? fact.payload.expression : fact.payload;
}

function leftover(lines: string[], shadow: Catalog, definition: Catalog): string | undefined {
  for (const [key, fact] of definition) {
    if (!shadow.has(key))
      lines.push(`${describe(fact, definition)} is missing from the Shadow database`);
  }
  if (lines.length === 0) return undefined;
  return `the Current migration leaves the Shadow database unlike the Definition database:\n${lines
    .map((line) => `  ${line}`)
    .join("\n")}`;
}

function describe(fact: Fact, catalog: Catalog): string {
  return `${fact.kind} ${qualified(fact, catalog)}`;
}
