import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineEnum, defineTable } from "../../runtime/definition/index.ts";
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

async function committed(body: string) {
  return memoryFileSystem({
    ...filesIn("db/migrations", [await writeMigration("000001-create-lines.sql", undefined, body)]),
  });
}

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

describe("ordering around the columns an expression reads", () => {
  it("rebuilds a generated column around a column it reads that changes type", async () => {
    const fileSystem = await committed(`create table public.lines (
  price integer not null,
  qty integer not null,
  total integer generated always as (price * qty) stored,
  half integer generated always as (price / 2)
);
`);
    const widened = defineDatabase({
      public: {
        lines: defineTable(
          (c) => ({
            price: c.bigint().notNull(),
            qty: c.integer().notNull(),
            total: c.bigint().generatedAs(),
            half: c.bigint().generatedAs("virtual"),
          }),
          (t) => ({ generated: { total: sql`${t.price} * ${t.qty}`, half: sql`${t.price} / 2` } }),
        ),
      },
    });

    const result = await run(fileSystem, widened);

    expect(result.sql).toBe(`alter table "public"."lines" drop column "total";

alter table "public"."lines" drop column "half";

-- hazard: rewrite
-- hazard: access_exclusive_lock
alter table "public"."lines" alter column "price" type bigint;

-- hazard: rewrite
-- hazard: access_exclusive_lock
alter table "public"."lines" add column "total" bigint generated always as ((price * qty)) stored;

alter table "public"."lines" add column "half" bigint generated always as ((price / 2)) virtual;
`);
  });

  it("rebuilds a generated column before a column its expression stops reading drops", async () => {
    const fileSystem = await committed(`create table public.lines (
  total integer generated always as (price * qty) stored,
  half integer generated always as (qty / 2),
  price integer not null,
  qty integer not null
);
`);
    const withoutQty = defineDatabase({
      public: {
        lines: defineTable(
          (c) => ({
            total: c.integer().generatedAs(),
            half: c.integer().generatedAs("virtual"),
            price: c.integer().notNull(),
          }),
          (t) => ({ generated: { total: sql`${t.price} * 2`, half: sql`${t.price} / 2` } }),
        ),
      },
    });

    const result = await run(fileSystem, withoutQty);

    expect(result.sql).toBe(`alter table "public"."lines" drop column "total";

alter table "public"."lines" drop column "half";

-- hazard: data_loss
alter table "public"."lines" drop column "qty";

-- hazard: rewrite
-- hazard: access_exclusive_lock
alter table "public"."lines" add column "total" integer generated always as ((price * 2)) stored;

alter table "public"."lines" add column "half" integer generated always as ((price / 2)) virtual;
`);
  });

  it("drops a generated column before a column it reads that drops too", async () => {
    const fileSystem = await committed(`create table public.lines (
  price integer not null,
  qty integer not null,
  half integer generated always as (qty / 2)
);
`);
    const priceOnly = defineDatabase({
      public: { lines: defineTable((c) => ({ price: c.integer().notNull() })) },
    });

    const result = await run(fileSystem, priceOnly);

    expect(result.sql).toBe(`-- hazard: data_loss
alter table "public"."lines" drop column "half";

-- hazard: data_loss
alter table "public"."lines" drop column "qty";
`);
  });

  it("adds a generated column after a new column it reads, whatever their order", async () => {
    const fileSystem = await committed("create table public.lines (price integer not null);\n");
    const withTotal = defineDatabase({
      public: {
        lines: defineTable(
          (c) => ({
            price: c.integer().notNull(),
            total: c.integer().generatedAs(),
            qty: c.integer().notNull().default("1"),
          }),
          (t) => ({ generated: { total: sql`${t.price} * ${t.qty}` } }),
        ),
      },
    });

    const result = await run(fileSystem, withTotal);

    expect(result.sql)
      .toBe(`alter table "public"."lines" add column "qty" integer not null default (1);

-- hazard: rewrite
-- hazard: access_exclusive_lock
alter table "public"."lines" add column "total" integer generated always as ((price * qty)) stored;
`);
  });
});

describe("an enum swap under a stored generated column", () => {
  const MOOD = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (mood public.mood, fixed public.mood generated always as ('a') stored);
insert into public.users (mood) values ('c'), ('a');
`;
  const reordered = defineEnum(["c", "b", "a"]);

  it("refuses a column the swap would retype, which Postgres can't do with USING", async () => {
    const kept = defineDatabase({
      public: {
        mood: reordered,
        users: defineTable(
          (c) => ({ mood: c.enum(reordered), fixed: c.enum(reordered).generatedAs() }),
          () => ({ generated: { fixed: sql`'a'` } }),
        ),
      },
    });

    await expect(run(await committed(MOOD), kept)).rejects.toThrow(
      `Generate can't remove or reorder a label of the enum "public"."mood" while a stored generated column has its type: "public"."users"."fixed".`,
    );
  });

  it("drops the expression of a column the Definition makes plain before the swap retypes it", async () => {
    const plain = defineDatabase({
      public: {
        mood: reordered,
        users: defineTable((c) => ({ mood: c.enum(reordered), fixed: c.enum(reordered) })),
      },
    });

    const result = await run(await committed(MOOD), plain);

    const statements = String(result.sql).split("\n\n");
    const dropped = statements.findIndex((line) => line.includes(`"fixed" drop expression`));
    const retyped = statements.findIndex((line) => line.includes(`"fixed" type public.mood`));
    expect(dropped).toBeGreaterThan(-1);
    expect(retyped).toBeGreaterThan(dropped);
    const { rows } = await db.driver.query("select fixed::text as fixed from public.users");
    expect(rows.map((row) => row["fixed"])).toStrictEqual(["a", "a"]);
  });
});
