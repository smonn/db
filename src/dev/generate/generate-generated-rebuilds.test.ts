import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { sql } from "../../runtime/query/index.ts";
import { generate } from "./generate.ts";
import { filesIn, memoryFileSystem } from "./memory-file-system.test-helper.ts";

const db = useTestDatabase();

beforeEach(async () => {
  await db.driver.execute(
    "drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;",
  );
});

async function committed(body: string) {
  return memoryFileSystem({
    ...filesIn("db/migrations", [await writeMigration("000001-create-lines.sql", undefined, body)]),
  });
}

function run(
  fileSystem: ReturnType<typeof memoryFileSystem>,
  definition: Parameters<typeof generate>[0]["definition"],
) {
  return generate({
    driver: db.driver,
    connect: db.connect,
    fileSystem,
    definition,
    migrations: "db/migrations",
  });
}

describe("rebuilding a generated column around what it reads", () => {
  it("keeps an index over a rebuilt generated column and a column before it", async () => {
    const fileSystem = await committed(`create table public.lines (
  total integer generated always as (price * 2) stored,
  price integer not null
);
create index both_columns on public.lines (total, price);
`);
    const widened = defineDatabase({
      public: {
        lines: defineTable(
          (c) => ({ total: c.bigint().generatedAs(), price: c.bigint().notNull() }),
          (t) => ({
            generated: { total: sql`${t.price} * 2` },
            indexes: [{ columns: [t.total, t.price], name: "both_columns" }],
          }),
        ),
      },
    });

    const result = await run(fileSystem, widened);

    expect(result.sql).toContain(
      `create index "both_columns" on "public"."lines" ("total", "price");`,
    );
  });

  it.each(["stored", "virtual"] as const)(
    "rebuilds a %s generated column around a column it reads that turns generated",
    async (storage) => {
      const fileSystem = await committed(`create table public.lines (
  price integer not null,
  qty integer not null,
  total integer generated always as (price * 2) ${storage}
);
`);
      const derived = defineDatabase({
        public: {
          lines: defineTable(
            (c) => ({
              price: c.integer().generatedAs(),
              qty: c.integer().notNull(),
              total: c.integer().generatedAs(storage),
            }),
            (t) => ({ generated: { price: sql`${t.qty} + 1`, total: sql`${t.qty} * 2` } }),
          ),
        },
      });

      const result = await run(fileSystem, derived);

      expect(result.sql).toContain(`alter table "public"."lines" drop column "total";`);
      expect(result.sql).toContain(`add column "total" integer generated always as ((qty * 2))`);
    },
  );
});
