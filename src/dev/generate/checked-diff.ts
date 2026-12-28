import { UnmodeledBlockerError, type TrackingSchema } from "../../runtime/internal/index.ts";
import { appliedRenames, type Catalog, type Rename } from "../catalog/index.ts";
import { diff, refuseTypeChanges, renameSql, type Diff } from "../diff/index.ts";
import { introspectIn } from "../introspect/index.ts";
import { blockerMessage, blockersOf, DEV_WORDING, SHADOW_WORDING } from "./blockers.ts";
import type { RollbackTransaction } from "./rollback.ts";

type RollbackScope = <T>(read: (tx: RollbackTransaction) => Promise<T>) => Promise<T>;

export type DiffTarget = {
  readonly to: Catalog;
  readonly declared: readonly Rename[];
  readonly tracking: TrackingSchema;
  readonly database: "shadow" | "dev";
  /** Refuses more once the renames ran, before the type changes and the scan. */
  readonly refuse?: (tx: RollbackTransaction, from: Catalog) => Promise<void>;
};

/** A hand edit runs instead of the diff, so nothing refuses or scans it (ADR-0025). */
export function uncheckedDiff(scope: RollbackScope, target: DiffTarget): Promise<Diff> {
  return scope(async (tx) => (await renamedDiff(tx, target)).result);
}

/**
 * The diff from the database `scope` reads to `to`, with the declared renames run first, after
 * every refusal and the Unmodeled blocker scan. One rolled-back scope holds all of it, so the scan
 * finds each object under the name the diff gives it.
 */
export function checkedDiff(scope: RollbackScope, target: DiffTarget): Promise<Diff> {
  return scope(async (tx) => {
    const { from, result } = await renamedDiff(tx, target);
    await target.refuse?.(tx, from);
    refuseTypeChanges({ from, to: target.to }, target.database);
    const blocked = blockerMessage(
      await blockersOf(tx, result.scans),
      target.database === "dev" ? DEV_WORDING : SHADOW_WORDING,
    );
    if (blocked !== undefined) throw new UnmodeledBlockerError(blocked);
    return result;
  });
}

/** The diff after the declared renames, with none of the checks. */
export async function renamedDiff(
  tx: RollbackTransaction,
  { to, declared, tracking }: Pick<DiffTarget, "to" | "declared" | "tracking">,
): Promise<{
  readonly from: Catalog;
  readonly renames: readonly Rename[];
  readonly result: Diff;
}> {
  const before = await introspectIn(tx, tracking);
  const renames = appliedRenames(declared, before);
  if (renames.length === 0) return { from: before, renames, result: diff(before, to) };
  await tx.execute(renames.map((rename) => renameSql(rename)).join(""));
  const from = await introspectIn(tx, tracking);
  return { from, renames, result: diff(from, to, renames) };
}
