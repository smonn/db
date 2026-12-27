import {
  CURRENT_FILENAME,
  matchingPrefix,
  splitCurrentHeader,
  type CurrentMigration,
  type ParsedMigration,
  type RecordedMigration,
  type TrackingSchema,
} from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import { compareRecorded, type RecordedChain } from "./recorded-chain.ts";

type CatchUpPath =
  | { readonly kind: "none" }
  | { readonly kind: "reset" }
  | { readonly kind: "replay"; readonly pending: readonly ParsedMigration[] }
  | { readonly kind: "diff"; readonly skipped: readonly string[] };

export async function chooseCatchUpPath(
  driver: Driver,
  tracking: TrackingSchema,
  chain: readonly ParsedMigration[],
  current: CurrentMigration | undefined,
): Promise<CatchUpPath> {
  // `lockDevDatabase` let an unmarked Database through only when it holds nothing to keep.
  if (!(await tracking.hasCurrentTable(driver))) return { kind: "reset" };
  return pathFrom(await readTracked(driver, tracking), chain, current);
}

type Tracked = {
  readonly recorded: readonly RecordedMigration[];
  /** False when the migrations table is missing or its last row was left `started` or `failed`. */
  readonly intact: boolean;
  readonly current: string | undefined;
};

async function readTracked(driver: Driver, tracking: TrackingSchema): Promise<Tracked> {
  const current = await tracking.readCurrent(driver);
  // Stryker disable next-line ArrayDeclaration: 1 survivor: equivalent, since a row with no hash mismatches the chain at index 0 as an empty list does.
  if (!(await tracking.hasMigrationsTable(driver))) return { recorded: [], intact: false, current };
  const recorded = await tracking.readRecorded(driver);
  const unfinished = (await tracking.readUnfinished(driver)) !== undefined;
  return { recorded: unfinished ? recorded.slice(0, -1) : recorded, intact: !unfinished, current };
}

function pathFrom(
  tracked: Tracked,
  chain: readonly ParsedMigration[],
  current: CurrentMigration | undefined,
): CatchUpPath {
  const state = tracked.intact ? compareRecorded(tracked.recorded, chain) : "diverged";
  if (state === "match" && tracked.current === current?.hash) return { kind: "none" };
  const pending = chain.slice(tracked.recorded.length);
  if (canReplay(state, tracked.current, pending, current)) return { kind: "replay", pending };
  return { kind: "diff", skipped: skippedFiles(tracked.recorded, chain, current) };
}

/**
 * Whether the Dev database holds a prefix of the chain and no Current migration, and every file to
 * replay can share one transaction (ADR-0020).
 */
function canReplay(
  state: RecordedChain,
  recordedCurrent: string | undefined,
  pending: readonly ParsedMigration[],
  current: CurrentMigration | undefined,
): boolean {
  return (
    state !== "diverged" &&
    recordedCurrent === undefined &&
    pending.every((migration) => !migration.noTransaction) &&
    (current === undefined || !splitCurrentHeader(current.body).noTransaction)
  );
}

/**
 * The files the diff path records without running: the Committed files after the recorded rows
 * that match the chain hash by hash, then `current.sql` when there is one.
 */
function skippedFiles(
  recorded: readonly RecordedMigration[],
  chain: readonly ParsedMigration[],
  current: CurrentMigration | undefined,
): string[] {
  const skipped = chain.slice(matchingPrefix(recorded, chain)).map(({ filename }) => filename);
  return current === undefined ? skipped : [...skipped, CURRENT_FILENAME];
}
