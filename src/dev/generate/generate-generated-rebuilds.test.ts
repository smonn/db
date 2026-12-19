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

const widenedLines = defineDatabase({
  public: {
    lines: defineTable(
      (c) => ({ price: c.bigint().notNull(), total: c.bigint().generatedAs() }),
      (t) => ({ generated: { total: sql`${t.price} * 2` } }),
    ),
  },
});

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

describe("an Unmodeled check on a rebuilt column", () => {
  it.each([
    ["a retype of a column it reads", "integer generated always as (price * 2) stored"],
    ["a column turning generated", "integer"],
  ])("names a check that would drop with it, for %s", async (_name, total) => {
    const fileSystem = await committed(`create table public.lines (
  price integer not null,
  total ${total},
  constraint positive check (total > 0)
);
`);
    await expect(run(fileSystem, widenedLines)).rejects.toThrow(
      `Unmodeled objects block what the Current migration drops or retypes:
  table column public.lines.total, which it rebuilds:
    table constraint positive on public.lines
`,
    );
  });

  it("leaves out the default of a column turning generated, which the Definition drops", async () => {
    const fileSystem = await committed(`create table public.lines (
  price integer not null,
  total integer default 0 check (total >= 0)
);
`);
    const derived = defineDatabase({
      public: {
        lines: defineTable(
          (c) => ({ price: c.integer().notNull(), total: c.integer().generatedAs() }),
          (t) => ({ generated: { total: sql`${t.price} * 2` } }),
        ),
      },
    });

    await expect(run(fileSystem, derived)).rejects.toThrow(
      `Unmodeled objects block what the Current migration drops or retypes:
  table column public.lines.total, which it rebuilds:
    table constraint lines_total_check on public.lines
Generate`,
    );
  });
});

describe("an Unmodeled grant or comment on a rebuilt column", () => {
  const table = `create table public.lines (
  price integer not null,
  total integer generated always as (price * 2) stored
);
`;

  it("names a column grant and its role", async () => {
    await db.driver.execute(
      "do $$ begin if not exists (select from pg_roles where rolname = 'rebuild_reader') then create role rebuild_reader; end if; end $$",
    );
    const fileSystem = await committed(
      `${table}grant select (total) on public.lines to rebuild_reader;\n`,
    );

    await expect(run(fileSystem, widenedLines)).rejects.toThrow(
      `Unmodeled objects block what the Current migration drops or retypes:
  table column public.lines.total, which it rebuilds:
    column grant SELECT to rebuild_reader
Generate`,
    );
  });

  it("names a column comment", async () => {
    const fileSystem = await committed(
      `${table}comment on column public.lines.total is 'the total';\n`,
    );

    await expect(run(fileSystem, widenedLines)).rejects.toThrow(
      `Unmodeled objects block what the Current migration drops or retypes:
  table column public.lines.total, which it rebuilds:
    column comment 'the total'
Generate`,
    );
  });

  it("leaves a column that carries neither to the rebuild", async () => {
    const fileSystem = await committed(table);

    const result = await run(fileSystem, widenedLines);

    expect(result.sql).toContain(`alter table "public"."lines" drop column "total";`);
  });
});
