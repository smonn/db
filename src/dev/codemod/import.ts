import {
  committedFilenames,
  parseMigration,
  quoteIdentifier,
  trackingSchema,
  writeMigration,
  type ParsedMigration,
} from "../../runtime/internal/index.ts";
import type { Driver, Queryable } from "../../runtime/ports/index.ts";
import { dbmateTable, dbmateVersions } from "./dbmate.ts";
import type { EjectPlan } from "./eject.ts";
import type { ImportAdapter, ToolFile } from "./format.ts";
import {
  checkDestinationFiles,
  checkDirectories,
  lockExistingDestination,
  publishFiles,
  readApplied,
  type Destination,
  type Publisher,
} from "./source.ts";

type Options = {
  readonly driver: Driver;
  readonly trackingSchema: string;
  readonly dbmateUrlSchema: string;
  readonly publish: Publisher | undefined;
  containsDirectory(this: void, parent: string, directory: string): boolean;
  readonly source: { readonly directory: string; list(): Promise<readonly ToolFile[]> };
  readonly destination: Destination & { hasCurrent(): Promise<boolean> };
};

export type ImportPlan = Omit<EjectPlan, "source" | "destination" | "bookkeeping"> & {
  readonly source: EjectPlan["destination"];
  readonly destination: EjectPlan["source"];
  readonly bookkeeping: {
    readonly createSchema: string | null;
    readonly createTable: boolean;
    readonly insertMigrations: readonly string[];
  };
};

type ImportFile = ToolFile & { from: string; version: string; hash: string };

const MAX_FILENAME_BYTES = 255;

function buildChain(steps: ReturnType<ImportAdapter["decode"]>["steps"]): Promise<ImportFile[]> {
  return steps.reduce(async (chain, step, index) => {
    const files = await chain;
    const slug = step.filename.slice(step.version.length, -4).replace(/^[-_]/u, "") || "migration";
    const filename = `${String(index + 1).padStart(6, "0")}-${slug}.sql`;
    const file = await writeMigration(filename, files.at(-1)?.hash, step.body, step);
    files.push({ ...file, from: step.filename, version: step.version });
    return files;
  }, Promise.resolve<ImportFile[]>([]));
}

export async function importDbmate(adapter: ImportAdapter, options: Options): Promise<ImportPlan> {
  const { plan, applied } = await planDbmateImport(adapter, options);
  if (options.publish !== undefined) {
    await publishFiles(options.publish, plan.files);
    await backfillImport(options, plan.bookkeeping, applied);
  }
  return plan;
}

async function backfillImport(
  options: Options,
  { createTable, insertMigrations }: ImportPlan["bookkeeping"],
  applied: readonly ParsedMigration[],
): Promise<void> {
  if (!createTable && insertMigrations.length === 0) return;
  const tracking = trackingSchema(options.trackingSchema);
  const table = tracking.migrationsTable;
  await options.driver.transaction(async (tx) => {
    await lockExistingDestination(tx, table, createTable);
    await tracking.ensureMigrationsTable(tx);
    await applied.reduce(
      (previous, migration) => previous.then(() => tracking.recordMigration(tx, migration)),
      Promise.resolve(),
    );
    await tx.execute("set constraints all immediate");
    const after = await readApplied(tx, tracking.name, applied);
    if (after.count !== applied.length) {
      throw new Error(`destination table ${table} did not accept the planned migrations`);
    }
  });
}

const UNSUPPLIED_REQUIRED_COLUMN = `with recursive unsupplied as (
  select attname, attnum, attnotnull or typnotnull as required, typbasetype
  from pg_catalog.pg_attribute join pg_catalog.pg_type on oid = atttypid
  where attrelid = $1::regclass and attnum > 0 and not attisdropped
    and not atthasdef and attidentity = '' and typdefaultbin is null
    and attname not in ('sequence', 'filename', 'hash', 'previous_hash', 'status')
  union all
  select u.attname, u.attnum, t.typnotnull, t.typbasetype
  from unsupplied u join pg_catalog.pg_type t on t.oid = u.typbasetype
)
select attname from unsupplied where required order by attnum limit 1`;

async function checkBackfillColumns(
  tx: Queryable,
  { table, count, createTable }: Awaited<ReturnType<typeof readApplied>>,
  applied: number,
): Promise<void> {
  if (createTable || count >= applied) return;
  const {
    rows: [column],
  } = await tx.query(UNSUPPLIED_REQUIRED_COLUMN, [table]);
  if (column !== undefined) {
    const name = quoteIdentifier(String(column["attname"]));
    throw new Error(`destination table ${table} requires a value for ${name}`);
  }
}

async function planDbmateImport(
  adapter: ImportAdapter,
  options: Options,
): Promise<{ plan: ImportPlan; applied: readonly ParsedMigration[] }> {
  const { source, destination, driver, trackingSchema: schemaName, dbmateUrlSchema } = options;
  checkDirectories(source.directory, destination.directory, options.containsDirectory);
  if (await destination.hasCurrent())
    throw new Error(`${destination.directory}/current.sql is a Current migration`);
  const { steps, losses } = adapter.decode(await source.list());
  const files = await buildChain(steps);
  const existing = await checkDestinationFiles(
    destination,
    files,
    (name) => committedFilenames([name]).length > 0,
  );

  return driver.transaction(async (tx) => {
    await tx.execute("set transaction isolation level repeatable read read only");
    const { table } = await dbmateTable(tx, dbmateUrlSchema);
    const versions = await dbmateVersions(tx, table, files, "source");
    if (versions === undefined) throw new Error(`source table ${table} does not exist`);
    const count = appliedCount(versions, files, table);
    const chain = files.map((file) => parseMigration(file));
    const recorded = await readApplied(tx, schemaName, chain);
    if (recorded.count !== 0 && (recorded.count !== count || existing.size !== files.length)) {
      throw new Error(
        `destination table ${recorded.table} has rows but destination files or applied membership differ from the plan`,
      );
    }
    await checkBackfillColumns(tx, recorded, count);
    const schema = quoteIdentifier(schemaName);
    const namespace = await tx.query("select to_regnamespace($1) is null as missing", [schema]);
    const plan: ImportPlan = {
      source: { directory: source.directory, tool: "dbmate", table },
      destination: { directory: destination.directory, table: recorded.table },
      files: planFiles(files, existing, count),
      bookkeeping: {
        createSchema: namespace.rows[0]!["missing"] === true ? schema : null,
        createTable: recorded.createTable,
        insertMigrations: files.slice(recorded.count, count).map(({ filename }) => filename),
      },
      losses: [
        "Migration files are renumbered.",
        "Original applied timestamps are unavailable.",
        ...losses,
      ],
    };
    return { plan, applied: chain.slice(0, count) };
  });
}

function planFiles(
  files: readonly ImportFile[],
  existing: ReadonlySet<string>,
  count: number,
): ImportPlan["files"] {
  return files.map(({ from, filename, content, version }, index) => {
    const action = existing.has(filename) ? "keep" : "write";
    if (action === "write" && new TextEncoder().encode(filename).length > MAX_FILENAME_BYTES) {
      throw new Error(
        `${from}: destination filename ${filename} exceeds ${MAX_FILENAME_BYTES} bytes in UTF-8`,
      );
    }
    return {
      from,
      to: filename,
      content,
      version,
      status: index < count ? "applied" : "pending",
      action,
    };
  });
}

function appliedCount(
  rows: readonly unknown[],
  files: readonly ImportFile[],
  table: string,
): number {
  const versions = new Set<unknown>(files.map(({ version }) => version));
  for (const version of rows) {
    if (!versions.delete(version))
      throw new Error(`${table}: version ${String(version)} has no unique source file`);
  }
  let count = 0;
  for (const [index, file] of files.entries()) {
    if (versions.has(file.version)) continue;
    if (index !== count)
      throw new Error(`${file.from}: applied dbmate versions must form a prefix`);
    count++;
  }
  return count;
}
