import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { UnmodeledBlockerError } from "../../runtime/internal/index.ts";
import { sql } from "../../runtime/query/index.ts";
import { generate, type GenerateOptions } from "./generate.ts";
import { generateOptions } from "./generate-options.test-helper.ts";
import { memoryFileSystem } from "./memory-file-system.test-helper.ts";

const db = useTestDatabase();

beforeEach(async () => {
  await db.driver.execute(
    "drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;",
  );
});

const plain = defineDatabase({
  public: { slots: defineTable((c) => ({ a: c.integer(), b: c.text() })) },
});

const definition = defineDatabase({
  public: {
    slots: defineTable(
      (c) => ({ a: c.integer(), b: c.text(), c: c.integer() }),
      (t) => ({ indexes: [{ columns: [sql`(lower(${t.b}) collate "C")`], name: "by_lower" }] }),
    ),
  },
});

function run(fileSystem = memoryFileSystem(), target: GenerateOptions["definition"] = definition) {
  return generate(generateOptions(db, fileSystem, target));
}

describe("a declared index that the Definition database reads back as Unmodeled", () => {
  it("fails naming the index and writes nothing", async () => {
    const fileSystem = memoryFileSystem();
    const failure = run(fileSystem);

    await expect(failure).rejects.toBeInstanceOf(UnmodeledBlockerError);
    await expect(failure).rejects.toThrow(/index public\.slots\.by_lower/u);
    expect(fileSystem.files.has("db/migrations/current.sql")).toBe(false);
  });

  it("writes no drop index when the Dev database already holds it", async () => {
    const fileSystem = memoryFileSystem();
    await run(fileSystem, plain);
    await db.driver.execute(
      `alter table public.slots alter column b type text collate "C"; create index by_lower on public.slots (lower(b));`,
    );

    await expect(run(fileSystem)).rejects.toThrow(/index public\.slots\.by_lower/u);
    const { rows } = await db.driver.query(
      "select indexname from pg_indexes where indexname = 'by_lower'",
    );
    expect(rows).toHaveLength(1);
  });
});
