import {
  ChainBrokenError,
  trackingSchema,
  type ParsedMigration,
} from "../../runtime/internal/index.ts";
import { checkRecorded, loadVerifiedMigrations } from "../../runtime/migrator/index.ts";
import type { MigrationFile, Queryable } from "../../runtime/ports/index.ts";

export async function verifyCommitted(files: readonly MigrationFile[]): Promise<ParsedMigration[]> {
  try {
    return await loadVerifiedMigrations({ list: () => Promise.resolve(files) });
  } catch (error) {
    throw new ChainBrokenError(error instanceof Error ? error.message : String(error));
  }
}

export async function readApplied(
  tx: Queryable,
  schema: string,
  chain: readonly ParsedMigration[],
): Promise<{ table: string; count: number }> {
  const tracking = trackingSchema(schema);
  if (await tracking.holdsCurrentMigration(tx)) {
    throw new Error(`${tracking.currentTable} records a Current migration`);
  }
  const table = tracking.migrationsTable;
  if (!(await tracking.hasMigrationsTable(tx))) {
    throw new Error(`source table ${table} does not exist`);
  }
  // Histories created before ADR-0020 have no status column. All their rows are applied.
  const select = `select sequence, filename, hash, previous_hash, coalesce(to_jsonb(m)->>'status', 'applied') as status from ${table} m order by sequence`;
  const { rows } = await tx.query(select);
  const recorded = rows.map((row) => ({
    filename: String(row["filename"]),
    hash: String(row["hash"]),
  }));
  for (const row of rows) {
    if (row["status"] !== "applied") {
      throw new Error(`${String(row["filename"])}: source row is ${String(row["status"])}`);
    }
  }
  checkRecorded(chain, recorded);
  rows.forEach((row, index) => {
    if (
      row["sequence"] !== index + 1 ||
      (row["previous_hash"] ?? undefined) !== chain[index]!.previous
    ) {
      throw new ChainBrokenError(
        `${String(row["filename"])}: recorded sequence or previous hash disagrees with the file chain`,
      );
    }
  });
  return { table, count: rows.length };
}
