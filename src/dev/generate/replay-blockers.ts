import { UnmodeledBlockerError } from "../../runtime/internal/index.ts";
import { migrate } from "../../runtime/migrator/index.ts";
import type { Connect, Driver, MigrationFile } from "../../runtime/ports/index.ts";
import { diff } from "../diff/index.ts";
import { withShadowDatabases, type ShadowOptions } from "../shadow/index.ts";
import { blockerMessage, DEV_WORDING, type Blocker } from "./blockers.ts";
import { blockersIn, diffToShadow, type DevDiffTarget } from "./dev-diff.ts";
import type { ReplayBlockers } from "./replay-in-shadow.ts";

export type ReplayBlockersTarget = DevDiffTarget & {
  /** The Dev database, on the Dev lock's connection, which also creates the Shadow. */
  readonly driver: Driver;
  readonly connect: Connect;
  readonly shadowOptions: ShadowOptions;
  readonly replayBlockers: ReplayBlockers;
};

/**
 * Throws an `UnmodeledBlockerError` when the files a replay runs drop, rebuild or retype past an
 * Unmodeled object that only the Dev database holds (#918). An object the `applied` files built
 * is theirs: a later file may drop it, and `migrate` would run that file as written.
 *
 * The endpoint scan adds blockers such as views to those found during replay. It diffs a
 * Shadow holding only `applied` against the files' Shadow, so
 * Modeled drift on the Dev database, which the replay leaves alone, scans nothing. That Shadow is
 * built only when the cheaper scan of the Dev database's own diff finds a blocker.
 */
export async function refuseReplayBlockers(
  target: ReplayBlockersTarget,
  applied: readonly MigrationFile[],
): Promise<void> {
  const others = await additionalBlockers(target, applied).catch((cause: unknown) => {
    // A hand edit can leave the declared rename target absent from the endpoint scan.
    const known = blockerMessage(target.replayBlockers, DEV_WORDING);
    if (known === undefined) throw cause;
    throw new UnmodeledBlockerError(known, { cause });
  });
  const message = blockerMessage([...target.replayBlockers, ...others], DEV_WORDING);
  if (message !== undefined) throw new UnmodeledBlockerError(message);
}

async function additionalBlockers(
  target: ReplayBlockersTarget,
  applied: readonly MigrationFile[],
): Promise<readonly Blocker[]> {
  const { driver, replayBlockers } = target;
  const candidates = await driver.transaction(async (tx) => {
    const { from, renames } = await diffToShadow(tx, target);
    return blockersIn(tx, diff(from, target.shadow, renames).scans);
  });
  const additional = ({ target: name, blocker }: Blocker) =>
    !replayBlockers.some(
      (b) => b.blocker === blocker && name.startsWith(`table column ${b.original}, which it `),
    );
  if (!candidates.some((candidate) => additional(candidate))) return [];
  return withShadowDatabases(
    driver,
    target.connect,
    async ({ shadow }) => {
      await migrate({
        driver: shadow,
        source: { list: () => Promise.resolve(applied) },
        trackingSchema: target.tracking.name,
      });
      const { scans, owned } = await shadow.transaction(async (tx) => {
        const { from, renames } = await diffToShadow(tx, target);
        const filesScans = diff(from, target.shadow, renames).scans;
        return { scans: filesScans, owned: await blockersIn(tx, filesScans) };
      });
      const onDev = await driver.transaction((tx) => blockersIn(tx, scans));
      const ownedKeys = new Set(owned.map((blocker) => key(blocker)));
      return onDev.filter((blocker) => additional(blocker) && !ownedKeys.has(key(blocker)));
    },
    target.shadowOptions,
  );
}

function key({ target, blocker }: Blocker): string {
  return `${target}\n${blocker}`;
}
