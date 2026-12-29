import { describe, expect, it } from "vitest";
import { defineDatabase, defineEnum, defineTable } from "../../runtime/definition/index.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { sql } from "../../runtime/query/index.ts";
import { generate } from "./generate.ts";
import { generateOptions } from "./generate-options.test-helper.ts";
import { useGenerateDatabase } from "./test-database.test-helper.ts";
import { filesIn, memoryFileSystem } from "./memory-file-system.test-helper.ts";

const db = useGenerateDatabase();

async function committed(body: string) {
  return memoryFileSystem({
    ...filesIn("db/migrations", [await writeMigration("000001-create-users.sql", undefined, body)]),
  });
}

function run(
  fileSystem: ReturnType<typeof memoryFileSystem>,
  definition: Parameters<typeof generate>[0]["definition"],
) {
  return generate(generateOptions(db, fileSystem, definition));
}

describe("an enum swap under a stored generated column", () => {
  const MOOD = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (mood public.mood, fixed public.mood generated always as ('a') stored);
insert into public.users (mood) values ('c'), ('a');
`;
  const reordered = defineEnum(["c", "b", "a"]);
  // Keeps `fixed` generated, so the swap would have to retype it.
  const kept = defineDatabase({
    public: {
      mood: reordered,
      users: defineTable(
        (c) => ({ mood: c.enum(reordered), fixed: c.enum(reordered).generatedAs() }),
        (_t) => ({ generated: { fixed: sql`'a'` } }),
      ),
    },
  });

  it("refuses a column the swap would retype, which Postgres can't do with USING", async () => {
    await expect(run(await committed(MOOD), kept)).rejects.toThrow(
      `Generate can't remove or reorder a label of the enum "public"."mood" while a stored generated column has its type: "public"."users"."fixed".`,
    );
  });

  it("lets a hand-edited Current migration through, which takes the column out around the swap", async () => {
    const fileSystem = await committed(MOOD);
    const body = `alter table public.users drop column fixed;
alter type public.mood rename to mood_old;
create type public.mood as enum ('c', 'b', 'a');
alter table public.users alter column mood type public.mood using mood::text::public.mood;
drop type public.mood_old;
alter table public.users add column fixed public.mood generated always as ('a') stored;
`;
    await fileSystem.writeFile("db/migrations/current.sql", body);
    const result = await run(fileSystem, kept);

    expect(result.sql).toBe(body);
    expect(result.leftover).toBeUndefined();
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

describe("a retype to an enum under a stored generated column", () => {
  const mood = defineEnum(["a", "b", "c"]);
  const START = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (label text, code text generated always as ('a') stored);
`;

  it("refuses one from text, since Postgres can't retype a generated column with USING", async () => {
    const retyped = defineDatabase({
      public: {
        mood,
        users: defineTable(
          (c) => ({ label: c.text(), code: c.enum(mood).generatedAs() }),
          (_t) => ({ generated: { code: sql`'a'` } }),
        ),
      },
    });

    await expect(run(await committed(START), retyped)).rejects.toThrow(
      `Generate can't retype the stored generated column "public"."users"."code" from text to public.mood: Postgres can't retype a generated column with USING, which a retype to an enum needs. Generate wrote no migration: write this one by hand, dropping the column and adding it again with its new type, or drop it in an earlier migration.`,
    );
  });

  it("rebuilds one that reads a column retyped beside it", async () => {
    const both = defineDatabase({
      public: {
        mood,
        users: defineTable(
          (c) => ({ label: c.enum(mood), code: c.enum(mood).generatedAs() }),
          (t) => ({ generated: { code: sql`${t.label}` } }),
        ),
      },
    });
    const start = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (label text, code text generated always as (label) stored);
insert into public.users (label) values ('b');
`;

    const result = await run(await committed(start), both);

    expect(result.sql).toContain(
      `alter table "public"."users" add column "code" public.mood generated always as (label) stored;`,
    );
    const { rows } = await db.driver.query("select code::text as code from public.users");
    expect(rows.map((row) => row["code"])).toStrictEqual(["b"]);
  });
});
