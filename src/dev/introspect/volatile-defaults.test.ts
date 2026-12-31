import { beforeEach, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { namesOf } from "../catalog/index.ts";
import { introspect } from "./introspect.ts";

const db = useTestDatabase();

beforeEach(async () => {
  await db.driver.execute("drop schema public cascade; create schema public;");
});

it("marks a default that calls a volatile function", async () => {
  await db.driver.execute(`
    create sequence seq;
    create function stable_one() returns integer language sql stable as 'select 1';
    create function volatile_one() returns integer language sql volatile as 'select 1';
    create table t (
      a double precision default random(),
      b uuid default gen_random_uuid(),
      c bigint default nextval('seq'),
      d text default random()::text,
      e integer default volatile_one(),
      f integer default stable_one(),
      g timestamptz default now(),
      h timestamptz default clock_timestamp(),
      i integer default 7,
      j text default 'random()'
    )`);

  const catalog = await introspect(db.driver);

  const volatile = [...catalog.values()]
    .filter((fact) => fact.kind === "default")
    .map((fact) => [namesOf(catalog, fact)[2], fact.payload.volatile]);
  expect(volatile).toStrictEqual([
    ["a", true],
    ["b", true],
    ["c", true],
    ["d", true],
    ["e", true],
    ["f", false],
    ["g", false],
    ["h", true],
    ["i", false],
    ["j", false],
  ]);
});

it("uses the resolved overload, operator and cast in column and domain defaults", async () => {
  await db.driver.execute(`
    create type mood as enum ('happy');
    create function score(integer) returns integer language sql stable as 'select $1';
    create function score(integer, integer) returns integer language sql volatile as 'select $1 + $2';
    create function score(mood) returns integer language sql volatile as 'select 1';
    create operator ## (function = score, leftarg = integer, rightarg = integer);
    create cast (mood as integer) with function score(mood);
    create domain plain as integer default score(1);
    create domain combined as integer default (1 ## 2);
    create domain converted as integer default abs('happy'::mood::integer);
    create table t (
      plain integer default score(1),
      combined integer default (1 ## 2),
      converted integer default abs('happy'::mood::integer)
    )`);

  const facts = Object.fromEntries(await introspect(db.driver));

  expect(facts).toMatchObject({
    "public\0t\0plain\0default": { payload: { volatile: false } },
    "public\0t\0combined\0default": { payload: { volatile: true } },
    "public\0t\0converted\0default": { payload: { volatile: true } },
    "public\0plain": { payload: { defaultVolatile: false } },
    "public\0combined": { payload: { defaultVolatile: true } },
    "public\0converted": { payload: { defaultVolatile: true } },
  });
});
