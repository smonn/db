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

  it("rebuilds a column of the enum that reads nothing the swap retypes", async () => {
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
    expect(result.hazards.map(({ kind }) => kind)).not.toContain("data_loss");
    const { rows } = await db.driver.query("select fixed::text as fixed from public.users");
    expect(rows.map((row) => row["fixed"])).toStrictEqual(["a", "a"]);
  });

  it("rebuilds the unique, index, and foreign key on the column with it", async () => {
    const users = defineTable(
      (c) => ({
        id: c.integer(),
        fixed: c.enum(reordered).unique().generatedAs(),
      }),
      (t) => ({
        generated: {
          fixed: sql`case when ${t.id} = 1 then 'a'::public.mood else 'b'::public.mood end`,
        },
        indexes: [{ columns: [t.fixed], name: "users_fixed" }],
      }),
    );
    const pets = defineTable((c) => ({
      fixed: c.enum(reordered).references(() => users.columns.fixed),
    }));
    const start = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (
  id integer,
  fixed public.mood unique generated always as (case when id = 1 then 'a'::public.mood else 'b'::public.mood end) stored
);
create index users_fixed on public.users (fixed);
create table public.pets (fixed public.mood references public.users (fixed));
insert into public.users (id) values (1), (2);
insert into public.pets (fixed) values ('b');
`;

    const result = await run(
      await committed(start),
      defineDatabase({ public: { mood: reordered, users, pets } }),
    );

    const added = String(result.sql).slice(String(result.sql).indexOf(`add column "fixed"`));
    expect(added).toContain(`add constraint "users_fixed_key" unique ("fixed");`);
    expect(added).toContain(`create index "users_fixed" on "public"."users" ("fixed");`);
    expect(added).toContain(`add constraint "pets_fixed_fkey" foreign key ("fixed")`);
    const { rows } = await db.driver.query(
      "select u.id from public.pets p join public.users u using (fixed)",
    );
    expect(rows).toStrictEqual([{ id: 2 }]);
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

    expect(result.sql).toContain(`alter table "public"."users" drop column "code";`);
    expect(result.sql).toContain(
      `alter table "public"."users" add column "code" public.mood generated always as`,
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
