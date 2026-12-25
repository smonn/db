import { UnmodeledBlockerError, type TrackingSchema } from "../../runtime/internal/index.ts";
import type { Queryable } from "../../runtime/ports/index.ts";
import { appliedRenames, type Catalog, type Rename } from "../catalog/index.ts";
import { diff, refuseTypeChanges, renameSql, type Hazard, type Scan } from "../diff/index.ts";
import { introspectIn } from "../introspect/index.ts";
import { blockerMessage, blockersOf, DEV_WORDING, type Blocker } from "./blockers.ts";

export type DevDiffTarget = {
  /** What the files describe: the Shadow's catalog with the Current migration applied. */
  readonly shadow: Catalog;
  /** The Definition's declared renames, run where the Dev database still holds the old name. */
  readonly declared: readonly Rename[];
  readonly tracking: TrackingSchema;
};

/** The diff from the database `tx` reads to the Shadow, with the declared renames run first. */
export async function diffToShadow(
  tx: Queryable,
  target: DevDiffTarget,
): Promise<{ readonly from: Catalog; readonly renames: readonly Rename[] }> {
  const { tracking } = target;
  const before = await introspectIn(tx, tracking);
  const renames = appliedRenames(target.declared, before);
  // Stryker disable next-line ConditionalExpression: 1 survivor: equivalent, since an empty savepoint reads the same catalog; the check only saves an introspection.
  const from = renames.length === 0 ? before : await renamedCatalog(tx, renames, tracking);
  return { from, renames };
}

/** The objects in `tx`'s database that block `scans`. Reads only: the renames roll back. */
export async function blockersIn(
  tx: Queryable,
  scans: readonly Scan[],
): Promise<readonly Blocker[]> {
  await tx.execute("savepoint smonn_db_scan");
  const blockers = await blockersOf(tx, scans);
  await tx.execute("rollback to savepoint smonn_db_scan");
  return blockers;
}

/**
 * Diffs the Dev database against the Shadow inside `tx` and applies the diff, then throws unless
 * the Dev database matches the Shadow, so the caller's transaction rolls back (#768). Returns the
 * steps it applied and their Hazards. Throws before applying when an Unmodeled object depends on
 * a column the diff drops, rebuilds or retypes.
 */
export async function applyDevDiff(
  tx: Queryable,
  target: DevDiffTarget,
): Promise<{ readonly sql: string; readonly hazards: readonly Hazard[] }> {
  const { shadow, tracking } = target;
  const { from, renames } = await diffToShadow(tx, target);
  // Stryker disable next-line StringLiteral: 1 survivor: equivalent, since `refuseTypeChanges` only tells "shadow" from anything else.
  refuseTypeChanges({ from, to: shadow }, "dev");
  const { sql, hazards, scans } = diff(from, shadow, renames);
  const blocked = blockerMessage(await blockersIn(tx, scans), DEV_WORDING);
  if (blocked !== undefined) throw new UnmodeledBlockerError(blocked);
  await tx.execute(sql);
  const left = diff(await introspectIn(tx, tracking), shadow).sql;
  if (left !== "") throw new Error(`the Dev database still differs from the files:\n${left}`);
  return { sql, hazards };
}

/**
 * The Dev database's catalog with `renames` run, read inside a savepoint that rolls them back, as
 * the Shadow's is (ADR-0024): the diff then opens with the renames.
 */
async function renamedCatalog(
  tx: Queryable,
  renames: readonly Rename[],
  tracking: TrackingSchema,
): Promise<Catalog> {
  await tx.execute("savepoint smonn_db_renames");
  await tx.execute(renames.map((rename) => renameSql(rename)).join(""));
  const catalog = await introspectIn(tx, tracking);
  await tx.execute("rollback to savepoint smonn_db_renames");
  return catalog;
}
