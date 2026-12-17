import { PostgresError, type ReservedSql, type Sql } from "postgres";
import type postgres from "postgres";
import type { Driver, Queryable, Session } from "../../runtime/ports/index.ts";
import { bindDateParams } from "./date-params.ts";
import { hasPostgresJsConnection, hasPostgresJsTypes } from "./value-types.ts";

type ParameterOrJSON = postgres.ParameterOrJSON<never>;

// Without params, postgres.js switches to the simple protocol unless `simple` is false.
const prepared = { prepare: true, simple: false };
const unprepared = { prepare: false, simple: false };

const inFailedTransaction = "25P02";
const queryCanceled = "57014";

// A connection lost any other way than by a FATAL from the server. postgres.js sets a socket error as
// the cause of one of these (#364).
const connectionGone = new Set(["CONNECTION_CLOSED", "CONNECTION_DESTROYED"]);

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String(error.code) : undefined;
}

// A statement past the client's `query_timeout` rejects with a QUERY_TIMEOUT, whose cause says how it
// ended: the server canceled it, or never answered the cancel, so postgres.js closed the connection.
function timeoutCause(error: unknown): string | undefined {
  return error instanceof Error && errorCode(error) === "QUERY_TIMEOUT"
    ? errorCode(error.cause)
    : undefined;
}

function connectionError(error: unknown): boolean {
  if (error instanceof PostgresError) return error.severity === "FATAL";
  return connectionGone.has(errorCode(error) ?? "") || timeoutCause(error) === "CANCEL_UNANSWERED";
}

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
function reservedConnection(reserved: ReservedSql): ReservedConnection {
  const connection = queryable(reserved, "in order");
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
    commit: async () => (await send(() => reserved.unsafe("commit").simple())).command,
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

// A reserved connection runs statements "in order": one resent after a later statement could follow
// the rollback meant to undo it.
function queryable(connection: ReservedSql | Sql, order: "any order" | "in order"): Queryable {
  let sent = 0;
  return {
    async query(text, params = []) {
      sent += 1;
      const turn = sent;
      // A client with `infer: true` types a Date param as timestamptz, which Postgres converts to a
      // timestamp in the session's zone. Sent as untyped UTC text, it takes its column's type.
      const bound = bindDateParams(text, params);
      const values = bound.values.map((value) => typedParam(connection, value));
      const result = await connection
        .unsafe(bound.text, values, prepared)
        .catch((error: unknown) => {
          // postgres.js resends only when a column's type OID changed, not its length or domain.
          if (!stalePlan(error) || (order === "in order" && turn !== sent)) throw error;
          return connection.unsafe(bound.text, values, unprepared).catch((resent: unknown) => {
            throw sqlState(resent) === inFailedTransaction ? error : resent;
          });
        });
      return { rows: [...result], count: result.count ?? 0 };
    },
    async execute(script) {
      sent += 1;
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

// DISCARD ALL minus DEALLOCATE ALL, which would drop the statements postgres.js caches per
// connection, so a cached statement would fail inside the next transaction on it. RESET ALL keeps
// the startup settings.
const discardAllButStatements =
  "set statement_timeout = 0; reset all; close all; set session authorization default; unlisten *; select pg_advisory_unlock_all(); discard plans; discard temp; discard sequences";

// The backend exits once idle, so no statement of the driver's fails with it.
const endBackendOnceIdle = "set idle_session_timeout = 1";

// A rollback with no open transaction warns, so client_min_messages hides it, and the rollback
// undoes that set. An aborted transaction refuses the set, so it gets the plain rollback.
type AfterRollback = { readonly quiet: string; readonly plain: string };
const quietRollback = "set client_min_messages = error; rollback";
const reset: AfterRollback = {
  quiet: `${quietRollback}; ${discardAllButStatements}`,
  plain: `rollback; ${discardAllButStatements}`,
};
const endBackend: AfterRollback = {
  quiet: `${quietRollback}; ${endBackendOnceIdle}`,
  plain: `rollback; ${endBackendOnceIdle}`,
};

const resetAttempts = 5;

function sqlState(error: unknown): string | undefined {
  return error instanceof PostgresError ? error.code : undefined;
}

// A FATAL error or a postgres.js connection error means the backend is gone.
function backendAlive(error: unknown): boolean {
  if (error instanceof PostgresError) return error.severity === "ERROR";
  return timeoutCause(error) === queryCanceled;
}

// A leaked statement_timeout governs every statement until the script clears it, so a busy server
// can cancel one, and the run starts again from whatever state the cancel left.
async function afterRollback(
  reserved: ReservedSql,
  scripts: AfterRollback,
  script = scripts.quiet,
  attempt = 1,
): Promise<void> {
  try {
    await reserved.unsafe(script).simple();
  } catch (error) {
    const next = attempt === resetAttempts ? undefined : retryScript(sqlState(error), scripts);
    if (next === undefined) throw error;
    await afterRollback(reserved, scripts, next, attempt + 1);
  }
}

function retryScript(code: string | undefined, scripts: AfterRollback): string | undefined {
  if (code === inFailedTransaction) return scripts.plain;
  if (code === queryCanceled) return scripts.quiet;
  return undefined;
}

// Releases the connection once it's reset. If the reset fails, the connection never goes back: its
// backend ends, and postgres.js drops it from the pool. Only when the backend can't be ended does it
// go back, and the reset's error surfaces.
async function returnToPool(reserved: ReservedSql): Promise<void> {
  try {
    await afterRollback(reserved, reset);
  } catch (error) {
    if (backendAlive(error)) {
      await afterRollback(reserved, endBackend).catch((endError: unknown) => {
        if (connectionError(endError)) return;
        reserved.release();
        throw error;
      });
    }
    return;
  }
  reserved.release();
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
  const driver: Driver = {
    ...queryable(sql, "any order"),
    transaction(fn) {
      return driver.session((session) => session.transaction(fn));
    },
    async session(fn) {
      const reserved = await sql.reserve();
      const connection = reservedConnection(reserved);
      let result;
      try {
        result = await fn(reservedSession(connection));
      } catch (error) {
        // postgres.js has already dropped a lost connection from the pool.
        if (connection.ended()) {
          throw error;
        }
        try {
          await returnToPool(reserved);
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
        await returnToPool(reserved);
      }
      return result;
    },
  };
  return driver;
}
