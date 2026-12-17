import { PostgresError } from "postgres";

export const inFailedTransaction = "25P02";
export const queryCanceled = "57014";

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

export function connectionError(error: unknown): boolean {
  if (error instanceof PostgresError) return error.severity === "FATAL";
  return connectionGone.has(errorCode(error) ?? "") || timeoutCause(error) === "CANCEL_UNANSWERED";
}

export function sqlState(error: unknown): string | undefined {
  return error instanceof PostgresError ? error.code : undefined;
}

// A FATAL error or a postgres.js connection error means the backend is gone.
export function backendAlive(error: unknown): boolean {
  if (error instanceof PostgresError) return error.severity === "ERROR";
  return timeoutCause(error) === queryCanceled;
}
