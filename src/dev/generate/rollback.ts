import type { Driver, Queryable, QueryResult } from "../../runtime/ports/index.ts";
import { isRolledBack, RolledBack } from "./rolled-back.ts";

export type { RollbackTransaction };

/** Only the rollback scopes below can construct the transaction a scan requires. */
class RollbackTransaction implements Queryable {
  readonly #tx: Queryable;

  constructor(tx: Queryable) {
    this.#tx = tx;
  }

  query(...args: Parameters<Queryable["query"]>): Promise<QueryResult> {
    return this.#tx.query(...args);
  }

  execute(script: string): Promise<void> {
    return this.#tx.execute(script);
  }
}

export async function withScanSavepoint<T>(
  tx: Queryable,
  read: (tx: RollbackTransaction) => Promise<T>,
): Promise<T> {
  await tx.execute("savepoint smonn_db_scan");
  const result = await read(new RollbackTransaction(tx));
  await tx.execute("rollback to savepoint smonn_db_scan");
  return result;
}

export async function withRollback<T>(
  shadow: Driver,
  read: (tx: RollbackTransaction) => Promise<T>,
): Promise<T> {
  const outcome = await shadow
    .transaction(async (tx) => {
      throw new RolledBack(await read(new RollbackTransaction(tx)));
    })
    .catch((error: unknown) => error);
  if (isRolledBack<T>(outcome)) return outcome.value;
  throw outcome;
}
