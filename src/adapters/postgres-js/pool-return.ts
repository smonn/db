import type { ReservedSql } from "postgres";
import {
  backendAlive,
  connectionError,
  inFailedTransaction,
  queryCanceled,
  sqlState,
} from "./errors.ts";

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
export async function returnToPool(reserved: ReservedSql): Promise<void> {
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
