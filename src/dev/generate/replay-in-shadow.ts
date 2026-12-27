import {
  acquireMigrationLock,
  CURRENT_FILENAME,
  explainBlockerError,
  type ParsedMigration,
  type TrackingSchema,
} from "../../runtime/internal/index.ts";
import { applyMigration } from "../../runtime/migrator/index.ts";
import type { Driver, Session } from "../../runtime/ports/index.ts";
import {
  checkpoint,
  markerBlockers,
  protectedColumns,
  type ReplayBlocker,
} from "./replay-columns.ts";

export type ShadowPlan = {
  readonly chain: readonly ParsedMigration[];
  readonly prefix: number | undefined;
};

export type ReplayBlockers = readonly ReplayBlocker[];

async function apply(
  session: Session,
  tracking: TrackingSchema,
  migration: ParsedMigration,
): Promise<void> {
  try {
    await applyMigration(session, tracking, migration, (fn) => session.transaction(fn));
  } catch (error) {
    throw explainBlockerError(error, {
      source: { kind: "committed", filename: migration.filename },
    });
  }
}

// A relation OID and attribute number identify a column only inside this one Shadow.
export async function replayInShadow(
  shadow: Driver,
  dev: Driver,
  tracking: TrackingSchema,
  { chain, prefix }: ShadowPlan,
): Promise<(current: string) => Promise<ReplayBlockers>> {
  const blocked: ReplayBlocker[] = [];
  const columns = await shadow.session(async (session) => {
    await acquireMigrationLock(session);
    await tracking.ensureMigrationsTable(session);
    const capture = () => protectedColumns(dev, session, tracking.name);
    const start = prefix === 0 ? capture() : Promise.resolve(undefined);
    return chain.reduce(async (previous, migration) => {
      const targets = await previous;
      await apply(session, tracking, migration);
      if (migration.sequence === prefix) return capture();
      await checkpoint(session, targets, migration, blocked);
      return targets;
    }, start);
  });
  return async (current) => {
    if (columns === undefined || prefix === undefined) return [];
    if (current !== "")
      await checkpoint(shadow, columns, { filename: CURRENT_FILENAME, body: current }, blocked);
    return [...blocked, ...markerBlockers(columns, chain[prefix]?.filename, current !== "")];
  };
}
