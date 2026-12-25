import type { DriverRow, Queryable } from "../../runtime/ports/index.ts";

export type RecordedQueryable = Queryable & {
  /** Every script `execute` ran, in order. */
  readonly executed: readonly string[];
};

/** A Queryable on an empty Postgres 18 database, whose only rows are the server version's. */
export function emptyDatabase(): RecordedQueryable {
  const executed: string[] = [];
  return {
    executed,
    execute: (script) => {
      executed.push(script);
      return Promise.resolve();
    },
    query: (text) => {
      const rows: DriverRow[] = text.includes("server_version_num")
        ? [{ server_version_num: "180000" }]
        : [];
      return Promise.resolve({ rows, count: rows.length });
    },
  };
}
