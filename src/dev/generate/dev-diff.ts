import type { TrackingSchema } from "../../runtime/internal/index.ts";
import type { Queryable } from "../../runtime/ports/index.ts";
import type { Catalog, Rename } from "../catalog/index.ts";
import { diff, renameSql, type Diff, type Hazard, type Scan } from "../diff/index.ts";
import { introspectIn } from "../introspect/index.ts";
import { blockersOf, type Blocker } from "./blockers.ts";
import { checkedDiff, renamedDiff } from "./checked-diff.ts";
import { withScanSavepoint } from "./rollback.ts";

export type DevDiffTarget = {
  /** What the files describe: the Shadow's catalog with the Current migration applied. */
  readonly shadow: Catalog;
  /** The Definition's declared renames, run where the Dev database still holds the old name. */
  readonly declared: readonly Rename[];
  readonly tracking: TrackingSchema;
};

/** The diff from the database `tx` reads to the Shadow, and the declared renames that open it. */
export function diffToShadow(
  tx: Queryable,
  { shadow, declared, tracking }: DevDiffTarget,
): Promise<{ readonly renames: readonly Rename[]; readonly result: Diff }> {
  return withScanSavepoint(tx, (scan) => renamedDiff(scan, { to: shadow, declared, tracking }));
}

/**
 * The objects in `tx`'s database that block `scans`, which name objects as `renames` leave them.
 * Reads only: the renames roll back.
 */
export function blockersIn(
  tx: Queryable,
  renames: readonly Rename[],
  scans: readonly Scan[],
): Promise<readonly Blocker[]> {
  const renameScans = renames.map((rename): Scan => ({ walk: "rename", sql: renameSql(rename) }));
  return withScanSavepoint(tx, (scan) => blockersOf(scan, [...renameScans, ...scans]));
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
  const { sql, hazards } = await checkedDiff((read) => withScanSavepoint(tx, read), {
    to: shadow,
    declared: target.declared,
    tracking,
    database: "dev",
  });
  await tx.execute(sql);
  const left = diff(await introspectIn(tx, tracking), shadow).sql;
  if (left !== "") throw new Error(`the Dev database still differs from the files:\n${left}`);
  return { sql, hazards };
}
