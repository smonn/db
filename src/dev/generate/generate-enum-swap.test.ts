import { describe, expect, it } from "vitest";
import {
  defineDatabase,
  defineDomain,
  defineEnum,
  defineTable,
} from "../../runtime/definition/index.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { generate, type GenerateOptions } from "./generate.ts";
import { generateOptions } from "./generate-options.test-helper.ts";
import { useGenerateDatabase } from "./test-database.test-helper.ts";
import { filesIn, memoryFileSystem } from "./memory-file-system.test-helper.ts";

const db = useGenerateDatabase();

/**
 * A Definition with `mood` holding `labels`, a table with a defaulted column of it, and a domain
 * over it for each of `domains`.
 */
function withMood(labels: string[], domains: readonly string[] = []) {
  const mood = defineEnum(labels);
  return defineDatabase({
    public: {
      mood,
      users: defineTable((c) => ({ mood: c.enum(mood).default("'a'") })),
      ...Object.fromEntries(domains.map((name) => [name, defineDomain((c) => c.enum(mood))])),
    },
  });
}

/** One Committed migration running `sql`. */
async function committed(sql: string): Promise<ReturnType<typeof memoryFileSystem>> {
  return memoryFileSystem(
    filesIn("db/migrations", [await writeMigration("000001-start.sql", undefined, sql)]),
  );
}

const generateFrom = async (definition: GenerateOptions["definition"], sql: string) =>
  generate(generateOptions(db, await committed(sql), definition));

const START = `create type public.mood as enum ('a', 'b', 'c');
create table public.users (mood public.mood default 'a');
insert into public.users values ('c'), ('a');
`;

describe("generate with an enum type swap", () => {
  it("removes a label in a migration the Shadow verifies, keeping the rows", async () => {
    const result = await generateFrom(withMood(["a", "c"]), START);

    expect(result.sql).toContain(
      `alter table "public"."users" alter column "mood" type public.mood using "mood"::text::public.mood;`,
    );
    expect(result.hazards.map(({ kind }) => kind)).toStrictEqual([
      "data_loss",
      "rewrite",
      "access_exclusive_lock",
    ]);
    const { rows } = await db.driver.query("select mood::text as mood from public.users");
    expect(rows.map((row) => row["mood"])).toStrictEqual(["c", "a"]);
  });

  it("reorders labels in a migration the Shadow verifies", async () => {
    const result = await generateFrom(withMood(["c", "b", "a"]), START);

    expect(result.hazards.map(({ kind }) => kind)).toStrictEqual([
      "rewrite",
      "access_exclusive_lock",
    ]);
    const { rows } = await db.driver.query(
      "select enumlabel from pg_enum where enumtypid = 'public.mood'::regtype order by enumsortorder",
    );
    expect(rows.map((row) => row["enumlabel"])).toStrictEqual(["c", "b", "a"]);
  });

  it("refuses the swap, naming each domain that depends on the enum", async () => {
    const sql = `${START}create domain public.calm as public.mood;
create domain public.still as public.mood;
`;

    const refused = generateFrom(withMood(["c", "b", "a"], ["calm", "still"]), sql);

    await expect(refused).rejects.toThrow(
      /^Generate can't remove or reorder a label of the enum "public"\."mood" while a domain depends on it: "public"\."calm", "public"\."still"\. /u,
    );
    await expect(refused).rejects.toThrow(
      / Generate wrote no migration: write this one by hand, dropping each domain before the swap and creating it again after, or drop the domains in an earlier migration\.$/u,
    );
  });

  it("refuses the swap before it names an Unmodeled blocker of the old type", async () => {
    const sql = `${START}create domain public.calm as public.mood;
create domain public.moods as public.mood[];
`;

    await expect(generateFrom(withMood(["c", "b", "a"], ["calm"]), sql)).rejects.toThrow(
      /^Generate can't remove or reorder a label of the enum "public"\."mood" while a domain depends on it/u,
    );
  });

  it("drops a domain the Definition removes before the swap drops the old type", async () => {
    const sql = `${START}create domain public.calm as public.mood;\n`;

    const result = await generateFrom(withMood(["c", "b", "a"]), sql);

    expect(result.sql).toMatch(
      /drop domain "public"\."calm";\n\ndrop type "public"\."mood_old";\n$/u,
    );
  });

  it("names a domain over the enum's array, which is Unmodeled, as blocking the old type's drop", async () => {
    const sql = `${START}create domain public.moods as public.mood[];\n`;

    await expect(generateFrom(withMood(["c", "b", "a"]), sql)).rejects.toThrow(
      /^Unmodeled objects block what the Current migration drops or retypes:\n {2}type public\.mood_old, which it drops:\n {4}type public\.moods\n/u,
    );
  });

  it("names the old type by its aside after a declared rename", async () => {
    const sql = `${START}create domain public.moods as public.mood[];\n`;
    const feeling = defineEnum(["c", "b", "a"], { renamedFrom: "mood" });
    const definition = defineDatabase({
      public: { feeling, users: defineTable((c) => ({ mood: c.enum(feeling).default("'a'") })) },
    });

    await expect(generateFrom(definition, sql)).rejects.toThrow(
      /^Unmodeled objects block what the Current migration drops or retypes:\n {2}type public\.feeling_old, which it drops:\n {4}type public\.moods\n/u,
    );
  });

  it("adds a label beside a domain over the enum", async () => {
    const sql = `${START}create domain public.calm as public.mood;\n`;

    const result = await generateFrom(withMood(["a", "b", "c", "d"], ["calm"]), sql);

    expect(result.sql).toBe(`alter type "public"."mood" add value 'd' after 'c';\n`);
  });
});
