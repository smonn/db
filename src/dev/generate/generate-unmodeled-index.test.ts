import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { UnmodeledBlockerError } from "../../runtime/internal/index.ts";
import { sql } from "../../runtime/query/index.ts";
import { commit } from "./commit.ts";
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
    await expect(failure).rejects.toHaveProperty(
      "message",
      `The Definition declares an index that generate reads back as Unmodeled, so it can't create or keep it:
  index public.slots.by_lower
Declare it without the explicit key collation or other option that generate does not model.`,
    );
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

  it("fails when a Committed migration holds it as a modeled index", async () => {
    const fileSystem = memoryFileSystem({
      "db/migrations/current.sql": `create table public.slots (a integer, b text collate "C", c integer);
create index by_lower on public.slots (lower(b));
`,
    });
    await run(fileSystem);
    await commit({
      driver: db.driver,
      fileSystem,
      migrations: "db/migrations",
      slug: "init",
      accept: [],
    });

    await expect(run(fileSystem)).rejects.toThrow(/index public\.slots\.by_lower/u);
  });
});

describe("a declared default that Postgres doesn't store", () => {
  it("generates, since only an index refuses when it isn't read back", async () => {
    const result = await run(
      memoryFileSystem(),
      defineDatabase({
        public: { slots: defineTable((c) => ({ b: c.text().default("null") })) },
      }),
    );

    expect(result.sql).toBe('create table "public"."slots" (\n  "b" text\n);\n');
  });
});

describe("generate with a hand-edited current.sql declaring the Unmodeled index", () => {
  it("keeps the edit and creates the index", async () => {
    const fileSystem = memoryFileSystem({
      "db/migrations/current.sql": `create table public.slots (a integer, b text, c integer);
create index by_lower on slots ((lower(b) collate "C"));
`,
    });

    const result = await run(fileSystem);

    expect(result.file).toBe("kept");
    expect(result.leftover).toBeUndefined();
    const { rows } = await db.driver.query(
      "select indexname from pg_indexes where indexname = 'by_lower'",
    );
    expect(rows).toHaveLength(1);
  });

  it("generates an empty diff once the edit is committed", async () => {
    const fileSystem = memoryFileSystem({
      "db/migrations/current.sql": `create table public.slots (a integer, b text, c integer);
create index by_lower on slots ((lower(b) collate "C"));
`,
    });
    await run(fileSystem);
    await commit({
      driver: db.driver,
      fileSystem,
      migrations: "db/migrations",
      slug: "init",
      accept: [],
    });

    const result = await run(fileSystem);

    expect(result.file).toBe("absent");
    expect(result.sql).toBeUndefined();
    const { rows } = await db.driver.query(
      "select indexname from pg_indexes where indexname = 'by_lower'",
    );
    expect(rows).toHaveLength(1);
  });

  it("accepts the index on a table renamed in the same generate", async () => {
    const fileSystem = memoryFileSystem({
      "db/migrations/current.sql": `create table public.slots_old (a integer, b text, c integer);
create index by_lower on slots_old ((lower(b) collate "C"));
`,
    });
    await run(fileSystem);
    await commit({
      driver: db.driver,
      fileSystem,
      migrations: "db/migrations",
      slug: "init",
      accept: [],
    });
    const renamed = defineDatabase({
      public: {
        slots: defineTable(
          (c) => ({ a: c.integer(), b: c.text(), c: c.integer() }),
          (t) => ({
            renamedFrom: "slots_old",
            indexes: [{ columns: [sql`(lower(${t.b}) collate "C")`], name: "by_lower" }],
          }),
        ),
      },
    });

    const result = await run(fileSystem, renamed);

    expect(result.sql).toMatch(/rename to "?slots"?/u);
    expect(result.sql).not.toMatch(/drop index/iu);
  });
});
