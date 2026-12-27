import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineDomain, defineEnum, defineTable } from "../definition/index.ts";
import { fragment } from "../sql/index.ts";
import { createClient, from, insert, type Query } from "./index.ts";
import { sides } from "./value-forms.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

const mood = defineEnum(["sad", "ok", "glad"] as const);
const domMood = defineDomain((c) => c.enum(mood));
const t = defineTable((c) => ({
  id: c.integer().notNull(),
  d: c.domain(domMood),
}));
const u = defineTable((c) => ({
  id: c.integer().notNull(),
  d: c.domain(domMood),
  m: c.enum(mood),
}));
const db = defineDatabase({ public: { mood, domMood, t, u } }, { casing: "snake_case" });

beforeAll(async () => {
  await testDatabase.driver.execute(`
    create type public.mood as enum ('sad', 'ok', 'glad');
    create domain public.dom_mood as public.mood;
    create table public.t (id integer not null, d public.dom_mood);
    create index t_d_idx on public.t (d);
    create table public.u (id integer not null, d public.dom_mood, m public.mood);
  `);
});

beforeEach(async () => {
  await testDatabase.driver.execute("truncate public.t, public.u");
  await client.run(
    insert(db.public.t).valuesMany([
      { id: 1, d: "sad" },
      { id: 2, d: "ok" },
      { id: 3, d: "glad" },
      { id: 4, d: null },
    ]),
  );
});

const ids = async (query: Query<{ id: number }>) => (await client.all(query)).map((row) => row.id);

describe("a comparison with an enum domain column", () => {
  it.each([
    [
      "eq",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.eq("ok")),
      [2],
    ],
    [
      "ne",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.ne("ok")),
      [1, 3],
    ],
    [
      "gt",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.gt("sad")),
      [2, 3],
    ],
    [
      "gte",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.gte("ok")),
      [2, 3],
    ],
    [
      "lt",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.lt("glad")),
      [1, 2],
    ],
    [
      "lte",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.lte("ok")),
      [1, 2],
    ],
    [
      "in",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.in(["sad", "glad"])),
      [1, 3],
    ],
    [
      "notIn",
      from(db.public.t)
        .pick("id")
        .orderBy((r) => r.id.asc())
        .where((r) => r.d.notIn(["sad", "glad"])),
      [2],
    ],
  ] as const)("runs %s", async (_operator, query, expected) => {
    expect(await ids(query)).toStrictEqual(expected);
  });

  it("reads the column as its enum, which keeps its index, and leaves the param bare", () => {
    expect(
      from(db.public.t)
        .where((r) => r.d.eq("ok"))
        .toSql().text,
    ).toContain(' where "d"::"public"."mood" = $1');
  });

  it.each([db, defineDatabase({ public: { mood, t } }, { casing: "snake_case" })])(
    "leaves a scalar enum domain bare for an element operand",
    (database) => {
      const table = database.public.t;
      const [column, operand] = sides(
        {
          source: { table, key: "d", alias: "t" },
          definition: table.columns.d,
          sql: () => fragment`"d"`,
        },
        { kind: "element", value: "ok" },
      );
      expect(fragment`${operand} = any(${column})`.toSql()).toStrictEqual({
        text: '$1 = any("d")',
        params: ["ok"],
      });
    },
  );

  it("can use an index on the column", async () => {
    const { text, params } = from(db.public.t)
      .where((r) => r.d.eq("ok"))
      .toSql();

    const plan = await testDatabase.driver.session(async (session) => {
      await session.execute("set enable_seqscan = off");
      return session.query(`explain ${text}`, params);
    });

    expect(JSON.stringify(plan.rows)).toContain("t_d_idx");
  });

  it("names the column and table when the domain isn't in the Database", () => {
    const partial = defineDatabase({ public: { mood, t } });

    expect(() =>
      from(partial.public.t)
        .where((r) => r.d.eq("ok"))
        .toSql(),
    ).toThrow(
      new Error(
        `Can't compare column "d" of "public"."t": its domain is not in the Database; roll it up beside the tables in a schema`,
      ),
    );
  });

  it("names the column and table when the enum under the domain isn't in the Database", () => {
    const partial = defineDatabase({ public: { domMood, t } });

    expect(() =>
      from(partial.public.t)
        .where((r) => r.d.eq("ok"))
        .toSql(),
    ).toThrow(
      new Error(
        `Can't compare column "d" of "public"."t": its enum is not in the Database; roll it up beside the tables in a schema`,
      ),
    );
  });

  describe("against another column", () => {
    beforeEach(async () => {
      await client.run(
        insert(db.public.u).valuesMany([
          { id: 1, d: "ok", m: "ok" },
          { id: 2, d: "ok", m: "glad" },
          { id: 3, d: "sad", m: "sad" },
        ]),
      );
    });

    it.each([
      [
        "eq between two enum domain columns",
        from(db.public.t)
          .innerJoin(db.public.u, (a, b) => a.d.eq(b.d))
          .select((_a, b) => ({ id: b.id }))
          .orderBy((_a, b) => b.id.asc()),
        [1, 2, 3],
      ],
      [
        "gt between two enum domain columns",
        from(db.public.t)
          .innerJoin(db.public.u, (a, b) => a.d.gt(b.d))
          .select((_a, b) => ({ id: b.id }))
          .orderBy((_a, b) => b.id.asc()),
        [1, 2, 3, 3],
      ],
      [
        "eq between an enum domain column and an enum column",
        from(db.public.t)
          .innerJoin(db.public.u, (a, b) => a.d.eq(b.m))
          .select((_a, b) => ({ id: b.id }))
          .orderBy((_a, b) => b.id.asc()),
        [1, 2, 3],
      ],
      [
        "lt between an enum domain column and an enum column",
        from(db.public.t)
          .innerJoin(db.public.u, (a, b) => a.d.lt(b.m))
          .select((_a, b) => ({ id: b.id }))
          .orderBy((_a, b) => b.id.asc()),
        [1, 2, 2],
      ],
    ] as const)("runs %s", async (_name, query, expected) => {
      expect(await ids(query)).toStrictEqual(expected);
    });
  });
});
