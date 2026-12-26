import { loadVerifiedMigrations } from "../../runtime/migrator/index.ts";
import type { Driver, MigrationSource, Queryable } from "../../runtime/ports/index.ts";
import {
  backfillDbmate,
  checkDestinationVersions,
  dbmateTable,
  dbmateVersions,
  isDbmateMigration,
} from "./dbmate.ts";
import type { EjectAdapter, EncodedFile } from "./format.ts";
import {
  checkDestinationFiles,
  checkDirectories,
  readApplied,
  type Destination,
} from "./source.ts";

type Options = {
  readonly driver: Driver;
  readonly trackingSchema: string;
  readonly dbmateUrlSchema: string;
  containsDirectory(this: void, parent: string, directory: string): boolean;
  readonly publish:
    | {
        mkdir(): Promise<void>;
        file(filename: string, content: string): Promise<void>;
      }
    | undefined;
  readonly source: {
    readonly directory: string;
    readonly migrations: MigrationSource;
    hasCurrent(): Promise<boolean>;
  };
  readonly destination: Destination;
};

export type EjectPlan = {
  readonly source: { readonly directory: string; readonly table: string };
  readonly destination: {
    readonly directory: string;
    readonly tool: "dbmate";
    readonly table: string;
  };
  readonly files: readonly {
    readonly from: string;
    readonly to: string;
    readonly content: string;
    readonly version: string;
    readonly status: "applied" | "pending";
    readonly action: "write" | "keep";
  }[];
  readonly bookkeeping: {
    readonly createSchema: string | null;
    readonly createTable: boolean;
    readonly insertVersions: readonly string[];
  };
  readonly losses: readonly string[];
};

export async function ejectDbmate(adapter: EjectAdapter, options: Options): Promise<EjectPlan> {
  const plan = await planDbmateEject(adapter, options);
  const { publish } = options;
  if (publish !== undefined) {
    await publish.mkdir();
    const writes = plan.files.filter((file) => file.action === "write");
    const results = await Promise.allSettled(
      writes.map((file) => publish.file(file.to, file.content)),
    );
    const failure = results.find((result) => result.status === "rejected");
    if (failure !== undefined) throw failure.reason;
    await backfillDbmate(options.driver, plan.destination.table, plan.bookkeeping);
  }
  return plan;
}

async function planDbmateEject(adapter: EjectAdapter, options: Options): Promise<EjectPlan> {
  const { source, destination, driver, trackingSchema, dbmateUrlSchema } = options;
  checkDirectories(source.directory, destination.directory, options.containsDirectory);
  if (await source.hasCurrent())
    throw new Error(`${source.directory}/current.sql is a Current migration`);
  const chain = await loadVerifiedMigrations(source.migrations);
  const { files, losses } = adapter.encode(chain);
  const existing = await checkDestinationFiles(destination, files, isDbmateMigration);

  return driver.transaction(async (tx) => {
    await tx.execute("set transaction isolation level repeatable read read only");
    const applied = await readApplied(tx, trackingSchema, chain);
    const { table, createSchema } = await dbmateTable(tx, dbmateUrlSchema);
    const versions = files.slice(0, applied.count).map(({ version }) => version);
    const bookkeeping = await planBookkeeping(tx, { table, versions, files, existing });
    return {
      source: { directory: source.directory, table: applied.table },
      destination: { directory: destination.directory, tool: "dbmate", table },
      files: chain.map(({ filename }, index) => {
        const file = files[index]!;
        return {
          from: filename,
          to: file.filename,
          content: file.content,
          version: file.version,
          status: index < applied.count ? "applied" : "pending",
          action: existing.has(file.filename) ? "keep" : "write",
        };
      }),
      bookkeeping: { createSchema, ...bookkeeping },
      losses: ["Applied timestamps are not carried over.", ...losses],
    };
  });
}

async function planBookkeeping(
  tx: Queryable,
  {
    table,
    versions,
    files,
    existing,
  }: {
    readonly table: string;
    readonly versions: readonly string[];
    readonly files: readonly EncodedFile[];
    readonly existing: ReadonlySet<string>;
  },
): Promise<Omit<EjectPlan["bookkeeping"], "createSchema">> {
  const recorded = await dbmateVersions(tx, table, files);
  if (recorded === undefined) return { createTable: true, insertVersions: versions };
  if (recorded.length === 0) return { createTable: false, insertVersions: versions };

  checkDestinationVersions(table, versions, recorded);
  const missing = files.find(({ filename }) => !existing.has(filename));
  if (missing !== undefined) {
    throw new Error(
      `destination table ${table} already has rows but ${missing.filename} is missing`,
    );
  }
  return { createTable: false, insertVersions: [] };
}
