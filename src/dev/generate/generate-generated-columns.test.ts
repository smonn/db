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

const NOTHING = {
  path: "db/migrations/current.sql",
  sql: undefined,
  file: "absent",
  devDatabase: { kind: "reset" },
  hazards: [],
  hints: [],
};

const definition = defineDatabase({
  public: {
    lines: defineTable(
      (c) => ({
        price: c.integer().notNull(),
        qty: c.integer().notNull(),
        total: c.integer().generatedAs(),
        half: c.integer().generatedAs("virtual"),
      }),
      (t) => ({ generated: { total: sql`${t.price} * ${t.qty}`, half: sql`${t.price} / 2` } }),
    ),
  },
});

type Definition = Parameters<typeof generate>[0]["definition"];

function run(fileSystem: ReturnType<typeof memoryFileSystem>, given: Definition) {
  return generate({
    driver: db.driver,
    connect: db.connect,
    fileSystem,
    definition: given,
    migrations: "db/migrations",
  });
}

describe("generating a declared generated column", () => {
  it("creates it stored or virtual, as Postgres deparses the expression", async () => {
    const result = await run(memoryFileSystem(), definition);

    expect(result.sql).toContain(`"total" integer generated always as ((price * qty)) stored`);
    expect(result.sql).toContain(`"half" integer generated always as ((price / 2)) virtual`);
  });

  it("keeps a hand-written generated column the Definition declares", async () => {
    const fileSystem = memoryFileSystem({
      ...filesIn("db/migrations", [
        await writeMigration(
          "000001-create-lines.sql",
          undefined,
          `create table public.lines (
  price integer not null,
  qty integer not null,
  total integer generated always as (price*qty) stored,
  half integer generated always as ( price/2 )
);
`,
        ),
      ]),
    });

    expect(await run(fileSystem, definition)).toStrictEqual(NOTHING);
  });
});

describe("rebuilding a generated column", () => {
  it("adds back an expression or partial index that names the column", async () => {
    const fileSystem = memoryFileSystem({
      ...filesIn("db/migrations", [
        await writeMigration(
          "000001-create-lines.sql",
          undefined,
          `create table public.lines (price integer not null, qty integer not null, total integer);
create index doubled on public.lines ((total * 2));
create index priced on public.lines (price) where total > 0;
`,
        ),
      ]),
    });
    const indexed = defineDatabase({
      public: {
        lines: defineTable(
          (c) => ({
            price: c.integer().notNull(),
            qty: c.integer().notNull(),
            total: c.integer().generatedAs(),
          }),
          (t) => ({
            generated: { total: sql`${t.price} * ${t.qty}` },
            indexes: [
              { columns: [sql`${t.total} * 2`], name: "doubled" },
              { columns: [t.price], where: sql`${t.total} > 0`, name: "priced" },
            ],
          }),
        ),
      },
    });

    const result = await run(fileSystem, indexed);

    expect(result.sql).toContain(`create index "doubled" on "public"."lines" ((total * 2));`);
    expect(result.sql).toContain(
      `create index "priced" on "public"."lines" ("price") where total > 0;`,
    );
  });
});
