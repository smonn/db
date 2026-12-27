/** Rolls back a transaction, carrying the value `withRollback` read before it. */
export class RolledBack<T> extends Error {
  readonly value: T;

  constructor(value: T) {
    super();
    this.value = value;
  }
}

export function isRolledBack<T>(outcome: unknown): outcome is RolledBack<T> {
  return outcome instanceof RolledBack;
}
