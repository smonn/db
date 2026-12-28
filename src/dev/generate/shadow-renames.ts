import type { Session } from "../../runtime/ports/index.ts";
import type { Rename } from "../catalog/index.ts";
import { renameSql } from "../diff/index.ts";
import { withRollback, type RollbackTransaction } from "./rollback.ts";

/** Runs `read` on the Shadow after `renames` inside a transaction, then rolls back. */
export function withRenames<T>(
  shadow: Session,
  renames: readonly Rename[],
  read: (tx: RollbackTransaction) => Promise<T>,
): Promise<T> {
  return withRollback(shadow, async (tx) => {
    if (renames.length > 0) await tx.execute(renames.map((rename) => renameSql(rename)).join(""));
    return read(tx);
  });
}
