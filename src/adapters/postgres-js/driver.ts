import { PostgresError, type ReservedSql, type Sql } from "postgres";
import type postgres from "postgres";
import type { Driver, Queryable, Session } from "../../runtime/ports/index.ts";
import { bindDateParams } from "./date-params.ts";
import { connectionError, inFailedTransaction, sqlState } from "./errors.ts";
import { returnToPool } from "./pool-return.ts";
import { hasPostgresJsConnection, hasPostgresJsTypes } from "./value-types.ts";

type ParameterOrJSON = postgres.ParameterOrJSON<never>;

// Without params, postgres.js switches to the simple protocol unless `simple` is false.
const prepared = { prepare: true, simple: false };
const unprepared = { prepare: false, simple: false };

// Counts what the driver sends on a connection. A stale statement is resent only while nothing has
// followed it there: a resend behind a later commit, rollback, or reset would run outside the
// transaction or session state it was sent in.
type Lane = { sent: number };

type ReservedConnection = {
  readonly statements: Queryable;
  /** Sends `commit` and returns the command tag Postgres answered with. */
  readonly commit: () => Promise<string>;
  /** Whether a statement on this connection failed because its connection is gone. */
  readonly ended: () => boolean;
};

// Once a statement fails because the connection's backend has ended, later ones reject unsent with
// that error, which says why. postgres.js would reject them with a bare CONNECTION_CLOSED.
// Only the connection's own statements judge this: `fn` may throw a socket error from its own I/O,
// or rethrow another connection's (#221).
function reservedConnection(reserved: ReservedSql, lane: Lane): ReservedConnection {
  const connection = queryable(reserved, lane);
  let lost: { readonly error: unknown } | undefined;
  async function send<T>(statement: () => Promise<T>): Promise<T> {
    if (lost !== undefined) {
      throw lost.error;
    }
    try {
      return await statement();
    } catch (error) {
      if (connectionError(error)) {
        lost ??= { error };
      }
      throw error;
    }
  }
  return {
    statements: {
      query: (text, params) => send(() => connection.query(text, params)),
      execute: (script) => send(() => connection.execute(script)),
    },
    commit: async () => {
      lane.sent += 1;
      return (await send(() => reserved.unsafe("commit").simple())).command;
    },
    ended: () => lost !== undefined,
  };
}

const booleanOid = 16;
const byteaOid = 17;
const bigintOid = 20;

function typedParam(connection: ReservedSql | Sql, value: unknown): ParameterOrJSON {
  // A client with `infer: true` types an array param by its first element, so a bigint array would
  // be sent as a bigint. Untyped, the array takes its type from where it's used, and that type's
  // serializer writes it: an array type's as array text, jsonb's as JSON.
  if (Array.isArray(value)) return connection.typed(value, 0);
  // Untyped bytes go out as `0,255` wherever Postgres doesn't name bytea itself: for text, or for a
  // domain over bytea that postgres.js hasn't loaded.
  if (value instanceof Uint8Array) return connection.typed(value, byteaOid);
  // Untyped, these are text wherever the query names no type, so `$1 < $2` finds 10n below 9n.
  if (typeof value === "boolean") return connection.typed(value, booleanOid);
  if (typeof value === "bigint") return connection.typed(value, bigintOid);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- postgres.js serializes any param value.
  return value as ParameterOrJSON;
}

// Postgres refuses a cached statement whose result columns changed. It checks before running the
// statement, so a resend can't write twice. An error with a `where` came from inside a procedure,
// which may have committed first.
function stalePlan(error: unknown): boolean {
  return (
    error instanceof PostgresError &&
    error.code === "0A000" &&
    error.routine === "RevalidateCachedQuery" &&
    error.where === undefined
  );
}

// Without a lane, statements run in any order: on a pool of several connections, where postgres.js
// refuses `begin`, each one commits alone.
function queryable(connection: ReservedSql | Sql, lane: Lane | undefined): Queryable {
  return {
    async query(text, params = []) {
      const turn = lane === undefined ? undefined : (lane.sent += 1);
      // A client with `infer: true` types a Date param as timestamptz, which Postgres converts to a
      // timestamp in the session's zone. Sent as untyped UTC text, it takes its column's type.
      const bound = bindDateParams(text, params);
      const values = bound.values.map((value) => typedParam(connection, value));
      const result = await connection
        .unsafe(bound.text, values, prepared)
        .catch((error: unknown) => {
          // postgres.js resends only when a column's type OID changed, not its length or domain.
          if (!stalePlan(error) || (lane !== undefined && turn !== lane.sent)) throw error;
          return connection.unsafe(bound.text, values, unprepared).catch((resent: unknown) => {
            throw sqlState(resent) === inFailedTransaction ? error : resent;
          });
        });
      return { rows: [...result], count: result.count ?? 0 };
    },
    async execute(script) {
      if (lane !== undefined) lane.sent += 1;
      await connection.unsafe(script).simple();
    },
  };
}

// postgres.js gives a reserved connection no `begin`, so the session sends the statements itself.
function reservedSession(connection: ReservedConnection): Session {
  const session = connection.statements;
  return {
    ...session,
    async transaction(fn) {
      await session.execute("begin");
      let result;
      let tag;
      try {
        result = await fn(session);
        tag = await connection.commit();
      } catch (error) {
        if (connection.ended()) {
          throw error;
        }
        try {
          await session.execute("rollback");
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            "transaction rejected, and its rollback failed",
            { cause: rollbackError },
          );
        }
        throw error;
      }
      // A failed statement aborts the transaction, and Postgres then answers `commit` with the tag
      // ROLLBACK and no error (#871). No transaction is open by then, so nothing more is sent.
      if (tag === "ROLLBACK") {
        throw new Error(
          "transaction rolled back at commit: a failed statement inside it aborted the transaction",
        );
      }
      return result;
    },
  };
}

function checkClient(sql: Sql): void {
  if (!hasPostgresJsTypes(sql.options.parsers)) {
    throw new Error(
      "postgresJsDriver needs a client created with postgres(url, { types: postgresJsTypes })",
    );
  }
  if (!hasPostgresJsConnection(sql.options.connection)) {
    throw new Error(
      "postgresJsDriver needs a client created with postgres(url, { connection: postgresJsConnection }), which sets DateStyle=ISO and bytea_output=hex",
    );
  }
}

/**
 * The caller owns `sql` and ends it. Create it with
 * `postgres(url, { types: postgresJsTypes, connection: postgresJsConnection })`, or rows hold
 * postgres.js's default values, or values in the database's DateStyle and bytea_output.
 *
 * Bytes are bound as bytea, a boolean as boolean, and a bigint as bigint. Any other param is bound
 * without a type, so Postgres reads it as the type of its column or other operand: an array is
 * written as array text, or as JSON for a json or jsonb. Each use of a repeated `$n` that holds a
 * `Date` is typed on its own, so one `Date` can meet a `timestamp` and a `timestamptz`. Where nothing names a type, such as
 * `$1 - interval '1 hour'`, write the cast: `$1::timestamptz - interval '1 hour'`. That holds for
 * every use of a repeated `$n`: `ts >= $1 and ts < $1 + interval '1 day'` fails, and it works
 * with `$1::timestamptz` on both uses.
 */
export function postgresJsDriver(sql: Sql): Driver {
  checkClient(sql);
  // One connection carries the pool's statements and every session's, so they share a lane.
  const pooled = sql.options.max === 1 ? { sent: 0 } : undefined;
  const driver: Driver = {
    ...queryable(sql, pooled),
    transaction(fn) {
      return driver.session((session) => session.transaction(fn));
    },
    async session(fn) {
      const lane = pooled ?? { sent: 0 };
      // A pool statement resent once the session has the connection would follow the session's.
      lane.sent += 1;
      const reserved = await sql.reserve();
      const connection = reservedConnection(reserved, lane);
      const release = () => {
        lane.sent += 1;
        return returnToPool(reserved);
      };
      let result;
      try {
        result = await fn(reservedSession(connection));
      } catch (error) {
        // postgres.js has already dropped a lost connection from the pool.
        if (connection.ended()) {
          throw error;
        }
        try {
          await release();
        } catch (resetError) {
          throw new AggregateError(
            [error, resetError],
            "session rejected, and its reset failed, so its connection went back to the pool without one",
            { cause: resetError },
          );
        }
        throw error;
      }
      if (!connection.ended()) {
        await release();
      }
      return result;
    },
  };
  return driver;
}
