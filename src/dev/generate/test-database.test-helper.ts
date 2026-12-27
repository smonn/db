import { beforeEach } from "vitest";
import {
  useTestDatabase,
  type TestDatabase,
} from "../../adapters/postgres-js/test-database.test-helper.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { generate, type GenerateOptions, type GenerateResult } from "./generate.ts";
import { generateOptions } from "./generate-options.test-helper.ts";
import { filesIn, memoryFileSystem } from "./memory-file-system.test-helper.ts";

export function useGenerateDatabase(
  reset = "drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;",
): TestDatabase {
  const db = useTestDatabase();
  beforeEach(() => db.driver.execute(reset));
  return db;
}

/** Generates against one Committed migration running `committed`, or none. */
export function useGenerateFrom(): {
  readonly db: TestDatabase;
  readonly generateFrom: (
    definition: GenerateOptions["definition"],
    committed?: string,
  ) => Promise<GenerateResult>;
} {
  const db = useGenerateDatabase();
  async function generateFrom(definition: GenerateOptions["definition"], committed?: string) {
    const files =
      committed === undefined
        ? []
        : [await writeMigration("000001-start.sql", undefined, committed)];
    return generate(
      generateOptions(db, memoryFileSystem(filesIn("db/migrations", files)), definition),
    );
  }
  return { db, generateFrom };
}
