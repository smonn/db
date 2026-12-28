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

/** The statements of `body`, without their Hazard comments. */
function bare(body: string | undefined): string[] {
  return String(body)
    .replaceAll(/^-- hazard: .*\n/gmu, "")
    .trim()
    .split("\n\n");
}

describe("an enum swap under a stored generated column", () => {
  const MOOD = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (mood public.mood, fixed public.mood generated always as ('a') stored);
insert into public.users (mood) values ('c'), ('a');
`;
  const reordered = defineEnum(["c", "b", "a"]);

  it("rebuilds a column the swap would retype, which Postgres can't do with USING", async () => {
    const kept = defineDatabase({
      public: {
        mood: reordered,
        users: defineTable(
          (c) => ({ mood: c.enum(reordered), fixed: c.enum(reordered).generatedAs() }),
          (_t) => ({ generated: { fixed: sql`'a'` } }),
        ),
      },
    });

    const result = await run(await committed(MOOD), kept);

    expect(result.sql).toContain(`alter table "public"."users" drop column "fixed";`);
    expect(result.sql).toContain(
      `add column "fixed" public.mood generated always as ('a'::public.mood) stored;`,
    );
    const { rows } = await db.driver.query("select fixed::text as fixed from public.users");
    expect(rows.map((row) => row["fixed"])).toStrictEqual(["a", "a"]);
  });

  it("rebuilds the keys, indexes, and foreign keys on such a column, and loses no data", async () => {
    const start = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (id integer, fixed public.mood generated always as ('a') stored unique);
create index users_id_fixed_idx on public.users (id, fixed);
create table public.posts (fixed public.mood references public.users (fixed));
insert into public.users (id) values (1);
insert into public.posts values ('a');
`;
    const users = defineTable(
      (c) => ({ id: c.integer(), fixed: c.enum(reordered).generatedAs().unique() }),
      (t) => ({ generated: { fixed: sql`'a'` }, indexes: [{ columns: [t.id, t.fixed] }] }),
    );
    const posts = defineTable((c) => ({
      fixed: c.enum(reordered).references(() => users.columns.fixed),
    }));

    const result = await run(
      await committed(start),
      defineDatabase({ public: { mood: reordered, users, posts } }),
    );

    expect(result.hazards.map(({ kind }) => kind)).not.toContain("data_loss");
    expect(bare(result.sql)).toStrictEqual([
      `alter type "public"."mood" rename to "mood_old";`,
      `alter table "public"."posts" drop constraint "posts_fixed_fkey";`,
      `drop index "public"."users_id_fixed_idx";`,
      `alter table "public"."users" drop constraint "users_fixed_key";`,
      `alter table "public"."users" drop column "fixed";`,
      `create type "public"."mood" as enum ('c', 'b', 'a');`,
      `alter table "public"."posts" alter column "fixed" type public.mood using "fixed"::text::public.mood;`,
      `alter table "public"."users" add column "fixed" public.mood generated always as ('a'::public.mood) stored;`,
      `alter table "public"."users" add constraint "users_fixed_key" unique ("fixed");`,
      `create index "users_id_fixed_idx" on "public"."users" ("id", "fixed");`,
      `alter table "public"."posts" add constraint "posts_fixed_fkey" foreign key ("fixed") references "public"."users" ("fixed");`,
      `drop type "public"."mood_old";`,
    ]);
    const { rows } = await db.driver.query("select fixed::text as fixed from public.posts");
    expect(rows.map((row) => row["fixed"])).toStrictEqual(["a"]);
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

  it("rebuilds one from text, since Postgres can't retype a generated column with USING", async () => {
    const retyped = defineDatabase({
      public: {
        mood,
        users: defineTable(
          (c) => ({ label: c.text(), code: c.enum(mood).generatedAs() }),
          (_t) => ({ generated: { code: sql`'a'` } }),
        ),
      },
    });

    const result = await run(await committed(START), retyped);

    expect(bare(result.sql)).toStrictEqual([
      `alter table "public"."users" drop column "code";`,
      `alter table "public"."users" add column "code" public.mood generated always as ('a'::public.mood) stored;`,
    ]);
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
