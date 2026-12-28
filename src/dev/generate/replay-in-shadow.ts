import {
  acquireMigrationLock,
  CURRENT_FILENAME,
  explainBlockerError,
  type ParsedMigration,
  type TrackingSchema,
} from "../../runtime/internal/index.ts";
import { applyMigration } from "../../runtime/migrator/index.ts";
import type { Driver, Session } from "../../runtime/ports/index.ts";
import type { Rename } from "../catalog/index.ts";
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
  { chain, prefix, declared }: ShadowPlan & { readonly declared: readonly Rename[] },
): Promise<(current: string) => Promise<ReplayBlockers>> {
  const blocked: ReplayBlocker[] = [];
  const captured = await shadow.session(async (session) => {
    await acquireMigrationLock(session);
    await tracking.ensureMigrationsTable(session);
    const capture = async (count: number) => ({
      columns: await protectedColumns(dev, session, tracking, declared),
      pending: chain[count]?.filename,
    });
    const start: Promise<Awaited<ReturnType<typeof capture>> | undefined> =
      prefix === 0 ? capture(0) : Promise.resolve(undefined);
    return chain.reduce<typeof start>(async (previous, migration) => {
      const targets = await previous;
      await apply(session, tracking, migration);
      if (migration.sequence === prefix) return capture(prefix);
      await checkpoint(session, targets?.columns, migration, blocked);
      return targets;
    }, start);
  });
  return async (current) => {
    if (captured?.columns === undefined) return [];
    const { columns, pending } = captured;
    if (current !== "")
      await checkpoint(shadow, columns, { filename: CURRENT_FILENAME, body: current }, blocked);
    return [...blocked, ...markerBlockers(columns, pending, current !== "")];
  };
}
