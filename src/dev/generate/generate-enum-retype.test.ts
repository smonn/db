import { describe, expect, it } from "vitest";
import { defineDatabase, defineEnum, defineTable } from "../../runtime/definition/index.ts";
import { useGenerateFrom } from "./test-database.test-helper.ts";

const { db, generateFrom } = useGenerateFrom();

const thing = defineTable((c) => ({ id: c.text().notNull(), name: c.text() }));

describe("generate with an enum retype", () => {
  it("retypes a text column to an enum in a migration the Shadow verifies", async () => {
    const mood = defineEnum(["a", "b"]);
    const definition = defineDatabase({
      public: { mood, users: defineTable((c) => ({ mood: c.enum(mood) })) },
    });

    const result = await generateFrom(
      definition,
      "create table public.users (mood text); insert into public.users values ('b');",
    );

    expect(result.sql).toContain(`type public.mood using "mood"::text::public.mood;`);
    const { rows } = await db.driver.query("select mood::text as mood from public.users");
    expect(rows.map((row) => row["mood"])).toStrictEqual(["b"]);
  });
});

describe("generate with a table that replaces a type of its name", () => {
  it.each([
    ["an enum", "create type public.thing as enum ('a');"],
    ["a domain", "create domain public.thing as text check (value <> 'x');"],
  ])("replaces %s in a migration the Shadow verifies", async (_name, start) => {
    const result = await generateFrom(defineDatabase({ public: { thing } }), start);

    expect(result.sql).toContain(`create table "public"."thing"`);
    expect(result.sql).not.toContain("add column");
    const { rows } = await db.driver.query(
      "select count(*)::int as n from information_schema.columns where table_name = 'thing'",
    );
    expect(rows[0]?.["n"]).toBe(2);
  });
});
