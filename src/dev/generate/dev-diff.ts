import { UnmodeledBlockerError, type TrackingSchema } from "../../runtime/internal/index.ts";
import type { Queryable } from "../../runtime/ports/index.ts";
import { appliedRenames, type Catalog, type Rename } from "../catalog/index.ts";
import { diff, refuseTypeChanges, renameSql, type Hazard } from "../diff/index.ts";
import { introspectIn } from "../introspect/index.ts";
import { unmodeledBlockers } from "./blockers.ts";

export type DevDiffTarget = {
  /** What the files describe: the Shadow's catalog with the Current migration applied. */
  readonly shadow: Catalog;
  /** The Definition's declared renames, run where the Dev database still holds the old name. */
  readonly declared: readonly Rename[];
  readonly tracking: TrackingSchema;
};

/** The diff from the Dev database to the Shadow, with the renames it runs first. */
async function devDiff(tx: Queryable, target: DevDiffTarget) {
  const { tracking } = target;
  const before = await introspectIn(tx, tracking);
  const renames = appliedRenames(target.declared, before);
  // Stryker disable next-line ConditionalExpression: 1 survivor: equivalent, since an empty savepoint reads the same catalog; the check only saves an introspection.
  const from = renames.length === 0 ? before : await renamedCatalog(tx, renames, tracking);
  return { from, renames };
}

/**
 * Throws an `UnmodeledBlockerError` when the diff from the Dev database to the Shadow drops,
 * rebuilds or retypes a column that an Unmodeled object on the Dev database depends on (ADR-0025).
 * Reads only: the rename scans run in a savepoint that rolls back.
 */
export async function refuseDevBlockers(tx: Queryable, target: DevDiffTarget): Promise<void> {
  const { from, renames } = await devDiff(tx, target);
  await scanBlockers(tx, diff(from, target.shadow, renames).scans);
}

async function scanBlockers(tx: Queryable, scans: Parameters<typeof unmodeledBlockers>[1]) {
  await tx.execute("savepoint smonn_db_scan");
  const blockers = await unmodeledBlockers(tx, scans);
  await tx.execute("rollback to savepoint smonn_db_scan");
  if (blockers !== undefined) throw new UnmodeledBlockerError(blockers);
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
  const { from, renames } = await devDiff(tx, target);
  refuseTypeChanges({ from, to: shadow }, "dev");
  const { sql, hazards, scans } = diff(from, shadow, renames);
  await scanBlockers(tx, scans);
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
