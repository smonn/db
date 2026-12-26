import {
  committedFilenames,
  parseMigration,
  quoteIdentifier,
  writeMigration,
} from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import { dbmateTable, dbmateVersions } from "./dbmate.ts";
import type { EjectPlan } from "./eject.ts";
import type { ImportAdapter, ToolFile } from "./format.ts";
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

export async function planDbmateImport(
  adapter: ImportAdapter,
  options: Options,
): Promise<ImportPlan> {
  const { source, destination, driver, trackingSchema, dbmateUrlSchema } = options;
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
    const recorded = await readApplied(tx, trackingSchema, chain, "destination");
    if (recorded.count !== 0 && (recorded.count !== count || existing.size !== files.length)) {
      throw new Error(
        `destination table ${recorded.table} has rows but destination files or applied membership differ from the plan`,
      );
    }
    const schema = quoteIdentifier(trackingSchema);
    const namespace = await tx.query("select to_regnamespace($1) is null as missing", [schema]);
    return {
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
  });
}

function planFiles(
  files: readonly ImportFile[],
  existing: ReadonlySet<string>,
  count: number,
): ImportPlan["files"] {
  return files.map(({ from, filename, content, version }, index) => ({
    from,
    to: filename,
    content,
    version,
    status: index < count ? "applied" : "pending",
    action: existing.has(filename) ? "keep" : "write",
  }));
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
