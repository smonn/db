import type postgres from "postgres";
import type { ReservedSql } from "postgres";

/** `reserved` as `sql.reserve()` returns it, for a test that wraps the connection it reserves. */
export function leasing(reserved: Promise<ReservedSql>): postgres.Leasing<ReservedSql> {
  const lease: postgres.Leasing<ReservedSql> = Object.assign(reserved, {
    cancel: () => Promise.resolve(),
    signal: () => lease,
  });
  return lease;
}
