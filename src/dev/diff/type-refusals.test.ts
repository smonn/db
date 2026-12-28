import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import type { Catalog } from "../catalog/index.ts";
import { introspect } from "../introspect/index.ts";
import { diff } from "./diff.ts";
import { relabeled, ungenerated } from "./enums.test-helper.ts";
import type { Refusal } from "./type-refusals.ts";

const db = useTestDatabase();

beforeEach(async () => {
  await db.driver.execute("drop schema public cascade; create schema public");
});

/** The database as it is, and the same with the enum `mood` swapped, as the Definition has it. */
async function swapped(sql: string): Promise<{ from: Catalog; to: Catalog }> {
  await db.driver.execute(sql);
  const from = await introspect(db.driver);
  return { from, to: relabeled(from, ["c", "b", "a"]) };
}

function refusalsOf({ from, to }: { from: Catalog; to: Catalog }): readonly Refusal[] {
  return diff(from, to).refusals;
}

/** The refusal of a swap of `mood` under the stored generated columns `columns`. */
function swapUnder(columns: string): Refusal {
  return {
    reason: `Generate can't remove or reorder a label of the enum "public"."mood" while a stored generated column has its type: ${columns}. Postgres can't retype a generated column with USING, which the swap needs`,
    byHand:
      "write this one by hand, dropping each column before the swap and adding it again after, or drop the columns in an earlier migration.",
  };
}

const MOOD = "create type mood as enum ('a', 'b', 'c');";

describe("the diff's refusal of an enum swap under a stored generated column", () => {
  it("refuses a column of the enum, naming the table and column", async () => {
    const catalogs = await swapped(`${MOOD}
      create table users (
        id integer,
        mood mood,
        feeling mood generated always as ('a') stored,
        other mood
      )`);

    expect(refusalsOf(catalogs)).toStrictEqual([swapUnder('"public"."users"."feeling"')]);
  });

  it("refuses a column of an array of the enum", async () => {
    const catalogs = await swapped(`${MOOD}
      create table users (
        mood mood,
        feelings mood[] generated always as (array['a'::mood]) stored
      )`);

    expect(refusalsOf(catalogs)).toStrictEqual([swapUnder('"public"."users"."feelings"')]);
  });

  it("names every such column, across tables", async () => {
    const catalogs = await swapped(`${MOOD}
      create table users (mood mood, feeling mood generated always as ('a') stored);
      create table pets (mood mood, feelings mood[] generated always as (array['a'::mood]) stored)`);

    expect(refusalsOf(catalogs)).toStrictEqual([
      swapUnder('"public"."pets"."feelings", "public"."users"."feeling"'),
    ]);
  });

  it("leaves a column that reads a column the swap retypes, which the diff rebuilds", async () => {
    const catalogs = await swapped(`${MOOD}
      create table users (mood mood, feeling mood generated always as (mood) stored)`);

    const { sql, refusals } = diff(catalogs.from, catalogs.to);

    expect(refusals).toStrictEqual([]);
    expect(sql).toContain(`alter table "public"."users" drop column "feeling";`);
    expect(sql).toContain(
      `alter table "public"."users" add column "feeling" public.mood generated always as (mood) stored;`,
    );
  });

  it("leaves a swap beside a generated column of another type", async () => {
    const catalogs = await swapped(`${MOOD}
      create table users (mood mood, n integer, doubled integer generated always as (n * 2) stored)`);

    expect(refusalsOf(catalogs)).toStrictEqual([]);
  });

  it("leaves a generated column of an enum that doesn't swap", async () => {
    const catalogs = await swapped(`${MOOD}
      create type size as enum ('s', 'm');
      create table users (mood mood, big size generated always as ('m') stored)`);

    expect(refusalsOf(catalogs)).toStrictEqual([]);
  });

  it("leaves a column the Definition makes plain, since the diff drops its expression first", async () => {
    const { from, to } = await swapped(`${MOOD}
      create table users (mood mood, feeling mood generated always as ('a') stored)`);

    const { sql, refusals } = diff(from, ungenerated(to));

    expect(refusals).toStrictEqual([]);
    expect(sql).toContain(`alter table "public"."users" alter column "feeling" drop expression;`);
  });

  it("leaves a column the Definition drops", async () => {
    const { from, to } = await swapped(`${MOOD}
      create table users (mood mood, feeling mood generated always as ('a') stored)`);
    const gone = new Map(
      [...to].filter(([key]) => !String(key).startsWith("public\0users\0feeling")),
    );

    expect(refusalsOf({ from, to: gone })).toStrictEqual([]);
  });

  it("leaves a column the Definition gives another type, which the swap doesn't retype", async () => {
    await db.driver.execute(`${MOOD}
      create table users (mood mood, feeling mood generated always as ('a') stored)`);
    const from = await introspect(db.driver);
    await db.driver.execute(`alter table users drop column feeling;
      alter table users add column feeling text generated always as ('m') stored`);
    const to = relabeled(await introspect(db.driver), ["c", "b", "a"]);

    expect(refusalsOf({ from, to })).toStrictEqual([]);
  });

  it("leaves an enum change that ADD VALUE reaches", async () => {
    await db.driver.execute(`${MOOD}
      create table users (mood mood, feeling mood generated always as ('a') stored)`);
    const from = await introspect(db.driver);

    expect(refusalsOf({ from, to: relabeled(from, ["a", "b", "c", "d"]) })).toStrictEqual([]);
  });

  it("matches the failure Postgres gives the retype", async () => {
    const catalogs = await swapped(`${MOOD}
      create table users (mood mood, feeling mood generated always as ('a') stored)`);

    expect(refusalsOf(catalogs)).toStrictEqual([swapUnder('"public"."users"."feeling"')]);
    await expect(
      db.driver.execute(
        `alter type mood rename to mood_old;
         create type mood as enum ('c', 'b', 'a');
         alter table users alter column feeling type mood using feeling::text::mood`,
      ),
    ).rejects.toThrow(/cannot specify USING when altering type of generated column/u);
  });
});
