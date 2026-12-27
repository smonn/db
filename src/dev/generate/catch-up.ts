import {
  acquireMigrationLock,
  CURRENT_FILENAME,
  parseMigration,
  type CurrentMigration,
  type ParsedMigration,
  type TrackingSchema,
  UnmodeledBlockerError,
} from "../../runtime/internal/index.ts";
import type {
  Driver,
  MigrationFile,
  MigrationSource,
  Queryable,
} from "../../runtime/ports/index.ts";
import type { Hazard } from "../diff/index.ts";
import { chooseCatchUpPath } from "./catch-up-path.ts";
import { applyDevDiff } from "./dev-diff.ts";
import { hazardsIn, type HazardLine } from "./hazards.ts";
import { refuseReplayBlockers, type ReplayBlockersTarget } from "./replay-blockers.ts";
import { replay, requireDevDatabase, resetDevDatabase } from "./reset.ts";

/** A Hazard in a Committed file that the catch-up applied. */
type AppliedHazard = HazardLine & { readonly file: string };

/** What generate did to bring the Dev database up to the files. */
export type DevDatabaseOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "reset" }
  | {
      readonly kind: "replayed";
      /** The Committed files it applied, in order, then `current.sql` when it applied that too. */
      readonly files: readonly string[];
      readonly hazards: readonly AppliedHazard[];
    }
  | {
      readonly kind: "diffed";
      /** The files the markers now record whose statements never ran in the Dev database. */
      readonly skipped: readonly string[];
      readonly hazards: readonly Hazard[];
    };

export type CatchUpTarget = ReplayBlockersTarget & {
  readonly source: MigrationSource;
  readonly committed: readonly MigrationFile[];
};

/** The tracking rows a catch-up writes beside its steps. */
type CatchUpMarkers = {
  /** The Committed migrations the Dev database now holds beyond its recorded rows, in order. */
  readonly migrations: readonly ParsedMigration[];
  /** The Current migration the Dev database now holds, if any. */
  readonly current: CurrentMigration | undefined;
  /** Whether `migrations` replaces every recorded row rather than following them. */
  readonly replace?: boolean;
};

/**
 * Takes the migrator's lock on the Dev lock's connection, which keeps it until the run ends, so
 * every read and the catch-up after it see the Database as this check did. Refuses a Database that
 * isn't a Dev database (ADR-0016). `lock` passes `signal` and `onWait` to `acquireMigrationLock`.
 */
export async function lockDevDatabase(
  driver: Driver,
  tracking: TrackingSchema,
  lock: {
    readonly signal: AbortSignal | undefined;
    readonly onWait: (() => void) | undefined;
  },
): Promise<void> {
  await driver.session(async (session) => {
    await acquireMigrationLock(session, lock);
    await requireDevDatabase(session, tracking);
  });
}

/**
 * Brings the Dev database up to the Committed files and `current`. Matching markers do nothing,
 * and an empty Database with no tracking tables yet resets, which builds it from the files.
 * With no Current migration recorded and recorded rows that are a prefix of the Committed chain,
 * it applies the new Committed files and `current` as written, then the markers, in one
 * transaction. Otherwise it diffs the Dev database against the Shadow (#768).
 */
export async function catchUp(
  target: CatchUpTarget,
  current?: CurrentMigration,
): Promise<DevDatabaseOutcome> {
  const { driver, source, tracking, committed } = target;
  const chain = committed.map((file) => parseMigration(file));
  const path = await chooseCatchUpPath(driver, tracking, chain, current);
  switch (path.kind) {
    // Stryker disable next-line StringLiteral: 1 survivor: equivalent, since the default returns `path` too.
    case "none":
      return path;
    case "reset":
      await resetDevDatabase(driver, source, tracking, { current });
      return path;
    case "replay":
      return replayNew(target, { migrations: path.pending, current });
    case "diff":
      return diffDev(target, { migrations: chain, current, replace: true }, path.skipped);
    // Stryker disable next-line ConditionalExpression: 1 survivor: unreachable, since the type forbids any other kind.
    default:
      return path satisfies never;
  }
}

async function replayNew(
  target: CatchUpTarget,
  markers: CatchUpMarkers,
): Promise<DevDatabaseOutcome> {
  const { driver, tracking } = target;
  const steps = markers.migrations.map(({ filename, body }) => ({ filename, body }));
  if (markers.current !== undefined) {
    steps.push({ filename: CURRENT_FILENAME, body: markers.current.body });
  }
  const applied = target.committed.slice(0, target.committed.length - markers.migrations.length);
  // Builds a Shadow when it scans one, which can't happen inside the transaction below.
  await refuseReplayBlockers(target, applied).catch((error: unknown) => {
    throw failedCatchUp(error);
  });
  await applyWithMarkers(
    driver,
    tracking,
    async (tx) => {
      for (const { filename, body } of steps) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each file builds on the one before it.
        await replay(filename, () => tx.execute(body));
      }
    },
    markers,
  );
  return {
    kind: "replayed",
    files: steps.map(({ filename }) => filename),
    hazards: markers.migrations.flatMap(({ filename, body }) =>
      hazardsIn(body).map(({ kind, statement }) => ({ file: filename, kind, statement })),
    ),
  };
}

/**
 * Diffs the Dev database against the Shadow and applies the result with the markers. A diff with
 * no steps and no skipped file only rewrote the markers, so it reports no change.
 */
async function diffDev(
  target: CatchUpTarget,
  markers: CatchUpMarkers,
  skipped: readonly string[],
): Promise<DevDatabaseOutcome> {
  const { driver, tracking } = target;
  const { sql, hazards } = await applyWithMarkers(
    driver,
    tracking,
    (tx) => applyDevDiff(tx, target),
    markers,
  );
  if (sql === "" && skipped.length === 0) return { kind: "none" };
  return { kind: "diffed", skipped, hazards };
}

/**
 * Runs `apply`, then writes `markers`, in one Dev database transaction. A failure rolls all of it
 * back, so the Dev database stays as it was (#245). Generate never resets on a failure: a visible
 * one beats a silent wipe (#768).
 */
async function applyWithMarkers<T>(
  driver: Driver,
  tracking: TrackingSchema,
  apply: (tx: Queryable) => Promise<T>,
  markers: CatchUpMarkers,
): Promise<T> {
  try {
    return await driver.transaction(async (tx) => {
      const applied = await apply(tx);
      if (markers.replace === true) {
        await tracking.ensureMigrationsTable(tx);
        await tracking.clearMigrations(tx);
      }
      for (const migration of markers.migrations) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each row references the one before it.
        await tracking.recordMigration(tx, migration);
      }
      await tracking.clearCurrent(tx);
      if (markers.current !== undefined) await tracking.recordCurrent(tx, markers.current.hash);
      return applied;
    });
  } catch (error) {
    throw failedCatchUp(error);
  }
}

/**
 * Says the Dev database was left as it was, and names `reset`, which a blocker's own hint names
 * after the Dev fix. A blocker stays an `UnmodeledBlockerError`, so `--json` reports its code.
 */
function failedCatchUp(error: unknown): Error {
  const prefix = "the Dev database didn't catch up, so it was left as it was: ";
  if (error instanceof UnmodeledBlockerError) {
    return new UnmodeledBlockerError(`${prefix}${error.message}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${prefix}${message}; run smonndb reset to rebuild it from the files`, {
    cause: error,
  });
}
