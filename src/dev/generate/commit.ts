import {
  acquireMigrationLock,
  CURRENT_FILENAME,
  currentHash,
  DEFAULT_TRACKING_SCHEMA,
  parseCurrent,
  parseMigration,
  readCommitted,
  splitCurrentHeader,
  trackingSchema,
  type ParsedMigration,
  type TrackingSchema,
  writeMigration,
} from "../../runtime/internal/index.ts";
import { verify } from "../../runtime/migrator/index.ts";
import type { Driver, FileSystem, Queryable } from "../../runtime/ports/index.ts";
import type { HazardKind } from "../diff/index.ts";
import { lockWaitNotice, withDevLock } from "./dev-lock.ts";
import { hazardRefusalError } from "./hazard-refusal.ts";
import { compareRecorded } from "./recorded-chain.ts";

export type CommitOptions = {
  /** The Dev database, which `generate` last replayed `current.sql` into. */
  readonly driver: Driver;
  readonly fileSystem: FileSystem;
  /** The directory holding the Committed migrations and `current.sql`. */
  readonly migrations: string;
  /** Kebab-case, named in the file as `000001-<slug>.sql`. */
  readonly slug: string;
  /** The schema `migrate` tracks into. Defaults to `smonn_db`. */
  readonly trackingSchema?: string;
  /** The Hazard kinds the caller accepts (ADR-0015); `commit` refuses any other kind in the file. */
  readonly accept: readonly HazardKind[];
  /**
   * Stops the wait for the migrator's lock; the wait then rejects (see `acquireMigrationLock`).
   * Only the wait: a run past it goes on to the end.
   */
  readonly signal?: AbortSignal | undefined;
  /** Receives one line when the migrator's lock is held and the commit has to wait. */
  readonly log?: (line: string) => void;
};

export type CommitResult = {
  /** The Committed migration it wrote. */
  readonly path: string;
};

const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Freezes `current.sql` into the next Committed migration, chained onto the tip (ADR-0008), then
 * records it and clears the tracking schema's `current` table in one Dev database transaction and
 * deletes `current.sql`. Holds the Dev lock, and the migrator's lock from before its check on, so a
 * runtime `migrate` waits for it. A `--! no-transaction` header on its first line carries into the
 * Committed file (ADR-0020). Refuses while `current.sql` has a Hazard kind outside `accept`, and
 * unless the Dev database holds `current.sql` as it reads now and every Committed migration before
 * it.
 */
export function commit(options: CommitOptions): Promise<CommitResult> {
  return withDevLock(options.driver, "commit", (driver) => commitLocked({ ...options, driver }));
}

async function commitLocked(options: CommitOptions): Promise<CommitResult> {
  const { driver, fileSystem, migrations, slug, signal, log } = options;
  const tracking = trackingSchema(options.trackingSchema ?? DEFAULT_TRACKING_SCHEMA);
  if (!KEBAB_CASE.test(slug)) {
    throw new Error(`slug ${JSON.stringify(slug)} must be kebab-case, such as create-users`);
  }
  // The Dev lock's connection keeps the migrator's lock until the run ends, so a runtime `migrate`
  // waits instead of changing the Database between the check and the transaction.
  await driver.session((session) =>
    acquireMigrationLock(session, { signal, onWait: lockWaitNotice(log) }),
  );
  const currentPath = `${migrations}/${CURRENT_FILENAME}`;
  const body = await readAcceptedBody(fileSystem, currentPath, options.accept);

  const committed = await readCommitted(fileSystem, migrations);
  await verify({ list: () => Promise.resolve(committed) });
  const chain = committed.map((file) => parseMigration(file));
  const tip = chain.find((migration) => migration.sequence === chain.length);
  const filename = `${String(chain.length + 1).padStart(6, "0")}-${slug}.sql`;
  const { noTransaction, sql } = splitCurrentHeader(body);
  const migration = await writeMigration(filename, tip?.hash, sql, { noTransaction });
  const path = `${migrations}/${filename}`;

  let wrote = false;
  try {
    await driver.transaction(async (tx) => {
      await checkDevReplayed(tx, tracking, { body, currentPath, chain, migrations });
      await fileSystem.writeFile(path, migration.content);
      wrote = true;
      await tracking.recordMigration(tx, parseMigration(migration));
      await tracking.clearCurrent(tx);
    });
  } catch (error) {
    if (wrote) await fileSystem.remove(path);
    throw error;
  }
  await fileSystem.remove(currentPath);
  return { path };
}

async function readAcceptedBody(
  fileSystem: FileSystem,
  currentPath: string,
  accept: readonly HazardKind[],
): Promise<string> {
  const content = await fileSystem.readFile(currentPath);
  if (content === undefined) throw new Error(`${currentPath} doesn't exist; run generate first`);
  const { body } = await parseCurrent(content);
  const refusal = hazardRefusalError(body, accept, currentPath);
  if (refusal !== undefined) throw refusal;
  return body;
}

/** Refuses unless the Dev database holds `current.sql` as it reads now and the whole Committed chain. */
async function checkDevReplayed(
  tx: Queryable,
  tracking: TrackingSchema,
  expected: {
    readonly body: string;
    readonly currentPath: string;
    readonly chain: readonly ParsedMigration[];
    readonly migrations: string;
  },
): Promise<void> {
  const { body, currentPath, chain, migrations } = expected;
  if ((await tracking.readCurrent(tx)) !== (await currentHash(body))) {
    throw new Error(
      `the Dev database hasn't replayed ${currentPath} as it reads now; run generate first`,
    );
  }
  if (compareRecorded(await tracking.readRecorded(tx), chain) !== "match") {
    throw new Error(
      `the Dev database's Committed migrations don't match the files in ${migrations}; run generate first`,
    );
  }
}
