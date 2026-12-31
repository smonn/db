import { ChainBrokenError } from "../../runtime/errors/index.ts";
import { trackingSchema, type ParsedMigration } from "../../runtime/internal/index.ts";
import { checkRecorded } from "../../runtime/migrator/index.ts";
import type { Queryable } from "../../runtime/ports/index.ts";
import type { ToolFile } from "./format.ts";

export type Destination = {
  readonly directory: string;
  list(): Promise<readonly { name: string; kind: "file" | "directory" | "other" }[]>;
  matches(file: ToolFile): Promise<boolean>;
};

export type Publisher = {
  mkdir(): Promise<void>;
  file(filename: string, content: string): Promise<void>;
};

export async function publishFiles(
  publish: Publisher,
  files: readonly { to: string; content: string; action: "write" | "keep" }[],
): Promise<void> {
  await publish.mkdir();
  const writes = files.filter((file) => file.action === "write");
  const results = await Promise.allSettled(
    writes.map((file) => publish.file(file.to, file.content)),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure !== undefined) throw failure.reason;
}

export async function lockExistingDestination(
  tx: Queryable,
  table: string,
  createTable: boolean,
): Promise<void> {
  if (createTable) return;
  const lock = `lock table ${table} in share row exclusive mode nowait`;
  await tx.execute(lock);
}

export function checkDirectories(
  source: string,
  destination: string,
  contains: (parent: string, path: string) => boolean,
): void {
  if (contains(source, destination) || contains(destination, source)) {
    throw new Error(`migration directories overlap: ${source} and ${destination}`);
  }
}

export async function checkDestinationFiles(
  destination: Destination,
  files: readonly ToolFile[],
  isMigration: (name: string) => boolean,
): Promise<ReadonlySet<string>> {
  const planned = new Map(files.map((file) => [file.filename, file]));
  const entries = await destination.list();
  const existing = new Set<string>();
  await Promise.all(
    entries.map(async ({ name, kind }) => {
      const file = planned.get(name);
      if (file === undefined) {
        if (kind !== "directory" && isMigration(name))
          throw new Error(`unexpected destination migration ${name}`);
        return;
      }
      if (kind !== "file" || !(await destination.matches(file))) {
        throw new Error(`destination file ${name} conflicts with the plan`);
      }
      existing.add(name);
    }),
  );
  return existing;
}

export async function readApplied(
  tx: Queryable,
  schema: string,
  chain: readonly ParsedMigration[],
  role: "source" | "destination" = "destination",
): Promise<{ table: string; count: number; createTable: boolean }> {
  const tracking = trackingSchema(schema);
  if (await tracking.holdsCurrentMigration(tx)) {
    throw new Error(`${tracking.currentTable} records a Current migration`);
  }
  const table = tracking.migrationsTable;
  if (!(await tracking.hasMigrationsTable(tx))) {
    if (role === "source") throw new Error(`source table ${table} does not exist`);
    return { table, count: 0, createTable: true };
  }
  // Histories created before ADR-0020 have no status column. All their rows are applied.
  const select = `select sequence, filename, hash, previous_hash, coalesce(to_jsonb(m)->>'status', 'applied') as status from ${table} m order by sequence`;
  const { rows } = await tx.query(select);
  const recorded = rows.map((row) => ({
    filename: String(row["filename"]),
    hash: String(row["hash"]),
  }));
  const unfinished = rows.find((row) => row["status"] !== "applied");
  if (unfinished !== undefined) {
    throw new Error(
      `${String(unfinished["filename"])}: ${role} row is ${String(unfinished["status"])}`,
    );
  }
  checkRecorded(chain, recorded);
  rows.forEach((row, index) => {
    if (role === "destination" && row["filename"] !== chain[index]!.filename) {
      throw new ChainBrokenError(
        `${String(row["filename"])}: recorded filename disagrees with the plan`,
      );
    }
    if (
      row["sequence"] !== index + 1 ||
      (row["previous_hash"] ?? undefined) !== chain[index]!.previous
    ) {
      throw new ChainBrokenError(
        `${String(row["filename"])}: recorded sequence or previous hash disagrees with the file chain`,
      );
    }
  });
  return { table, count: rows.length, createTable: false };
}
