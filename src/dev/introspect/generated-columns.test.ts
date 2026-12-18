import { beforeEach, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { namesOf } from "../catalog/index.ts";
import { introspect } from "./introspect.ts";

const db = useTestDatabase();

beforeEach(async () => {
  await db.driver.execute("drop schema public cascade; create schema public;");
});

it("reads a generation expression and its storage as a fact under its column", async () => {
  await db.driver.execute(`
    create table t (
      n integer,
      plain integer,
      doubled integer generated always as (n * 2) stored,
      tripled integer generated always as (n * 3) virtual,
      implicit integer generated always as (n + 1)
    )`);

  const catalog = await introspect(db.driver);

  const facts = [...catalog.values()]
    .filter((fact) => ["default", "generated"].includes(fact.kind))
    .map((fact) => [namesOf(catalog, fact).join("."), fact.payload]);
  expect(facts).toStrictEqual([
    ["public.t.doubled.generated", { expression: "(n * 2)", storage: "stored", reads: ["n"] }],
    ["public.t.tripled.generated", { expression: "(n * 3)", storage: "virtual", reads: ["n"] }],
    ["public.t.implicit.generated", { expression: "(n + 1)", storage: "virtual", reads: ["n"] }],
  ]);
});

it("reads the columns an expression reads from pg_depend, in table order, not its own", async () => {
  await db.driver.execute(`
    create table t (
      a integer,
      b integer,
      c integer,
      total integer generated always as (c + a * a) stored,
      fixed integer generated always as (1) virtual
    )`);

  const catalog = await introspect(db.driver);

  const facts = [...catalog.values()]
    .filter((fact) => fact.kind === "generated")
    .map((fact) => [namesOf(catalog, fact).join("."), fact.payload]);
  expect(facts).toStrictEqual([
    [
      "public.t.total.generated",
      { expression: "(c + (a * a))", storage: "stored", reads: ["a", "c"] },
    ],
    ["public.t.fixed.generated", { expression: "1", storage: "virtual", reads: [] }],
  ]);
});
