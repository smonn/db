import type { Queryable, QueryResult, Session } from "../../runtime/ports/index.ts";
import { isRolledBack, RolledBack } from "./rolled-back.ts";

export type { RollbackTransaction };

/** Only the rollback scopes below can construct the transaction a scan requires. */
class RollbackTransaction implements Queryable {
  #tx: Queryable | undefined;

  private constructor(tx: Queryable) {
    this.#tx = tx;
  }

  static async read<T>(tx: Queryable, read: (scan: RollbackTransaction) => Promise<T>): Promise<T> {
    const scan = new RollbackTransaction(tx);
    try {
      return await read(scan);
    } finally {
      scan.#tx = undefined;
    }
  }

  #run<T>(statement: (tx: Queryable) => Promise<T>): Promise<T> {
    if (this.#tx === undefined) return Promise.reject(new Error("rollback transaction has ended"));
    return statement(this.#tx);
  }

  query(...args: Parameters<Queryable["query"]>): Promise<QueryResult> {
    return this.#run((tx) => tx.query(...args));
  }

  execute(script: string): Promise<void> {
    return this.#run((tx) => tx.execute(script));
  }
}

export async function withScanSavepoint<T>(
  tx: Queryable,
  read: (tx: RollbackTransaction) => Promise<T>,
): Promise<T> {
  await tx.execute("savepoint smonn_db_scan");
  try {
    return await RollbackTransaction.read(tx, read);
  } finally {
    await tx.execute("rollback to savepoint smonn_db_scan");
    await tx.execute("release savepoint smonn_db_scan");
  }
}

export async function withRollback<T>(
  shadow: Session,
  read: (tx: RollbackTransaction) => Promise<T>,
): Promise<T> {
  const outcome = await shadow
    .transaction(async (tx) => {
      throw new RolledBack(await RollbackTransaction.read(tx, read));
    })
    .catch((error: unknown) => error);
  if (isRolledBack<T>(outcome)) return outcome.value;
  throw outcome;
}
