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

async function committed(body: string) {
  return memoryFileSystem({
    ...filesIn("db/migrations", [await writeMigration("000001-create-users.sql", undefined, body)]),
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

  it("rebuilds a column that reads a column the swap retypes", async () => {
    const reading = defineDatabase({
      public: {
        mood: reordered,
        users: defineTable(
          (c) => ({ mood: c.enum(reordered), feeling: c.enum(reordered).generatedAs() }),
          (t) => ({ generated: { feeling: sql`${t.mood}` } }),
        ),
      },
    });
    const start = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (mood public.mood, feeling public.mood generated always as (mood) stored);
insert into public.users (mood) values ('c'), ('a');
`;

    const result = await run(await committed(start), reading);

    expect(result.sql).toContain(`alter table "public"."users" drop column "feeling";`);
    expect(result.sql).toContain(
      `alter table "public"."users" add column "feeling" public.mood generated always as (mood) stored;`,
    );
    const { rows } = await db.driver.query("select feeling::text as feeling from public.users");
    expect(rows.map((row) => row["feeling"])).toStrictEqual(["c", "a"]);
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
