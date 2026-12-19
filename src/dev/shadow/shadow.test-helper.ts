import type { Driver } from "../../runtime/ports/index.ts";

/** Whether a database of that name exists on `server`. */
export function databaseExistsOn(server: Driver): (name: string) => Promise<boolean> {
  // Other test files may hold their own Shadow databases on the same server at the same time.
  return async (name) => {
    const { rows } = await server.query("select from pg_database where datname = $1", [name]);
    return rows.length === 1;
  };
}

export async function currentDatabase(driver: Driver): Promise<string> {
  const {
    rows: [row],
  } = await driver.query("select current_database() as name");
  return String(row?.["name"]);
}

/**
 * A Driver over `server` that lists `idle` as the idle databases a sweep may drop, and records
 * each script it executes in `executed`. The names need not exist, so no other test's sweep can
 * match them.
 */
export function listingIdleDatabases(
  server: Driver,
  idle: readonly string[],
  executed: string[],
): Driver {
  return {
    ...server,
    query: (text, params) =>
      text.includes("pg_stat_activity")
        ? Promise.resolve({ rows: idle.map((name) => ({ name })), count: idle.length })
        : server.query(text, params),
    execute: (script) => {
      executed.push(script);
      return server.execute(script);
    },
  };
}
