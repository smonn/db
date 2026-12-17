import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { createClient } from "./client.ts";
import { from } from "./from.ts";
import { insert } from "./insert.ts";
import { sql } from "./sql.ts";
import { update } from "./update.ts";

const testDatabase = useTestDatabase();
const client = createClient(testDatabase.driver);

type Json = number | string | Json[] | { [key: string]: Json };
const db = defineDatabase({
  public: {
    docs: defineTable((c) => ({
      id: c.integer().notNull(),
      doc: c.jsonb<Json>(),
      list: c.jsonb<Json>().array(),
    })),
  },
});

beforeEach(async () => {
  await testDatabase.driver.execute(
    "drop table if exists public.docs; create table public.docs (id integer not null, doc jsonb, list jsonb[])",
  );
});

describe("a JSON array as a value of a jsonb column", () => {
  it("writes each element of a jsonb[] as one jsonb value, whatever it holds", async () => {
    await client.run(
      insert(db.public.docs).values({ id: 1, list: [[1, 2], { a: [1] }, null, [[3], [4]], []] }),
    );

    const raw = await client.all(sql<{ list: string }>`select list::text from public.docs`);
    const rows = await client.all(from(db.public.docs).select((d) => ({ list: d.list })));

    expect(raw).toStrictEqual([
      { list: String.raw`{"[1, 2]","{\"a\": [1]}",NULL,"[[3], [4]]",[]}` },
    ]);
    expect(rows).toStrictEqual([{ list: [[1, 2], { a: [1] }, null, [[3], [4]], []] }]);
  });

  it("writes a jsonb[] element that is an array on update and matches it with eq", async () => {
    await client.run(insert(db.public.docs).values({ id: 1 }));
    await client.run(
      update(db.public.docs)
        .set({ list: [[1, 2], [3]] })
        .allRows(),
    );

    const hit = await client.all(
      from(db.public.docs)
        .where((d) => d.list.eq([[1, 2], [3]]))
        .pick("id"),
    );

    expect(hit).toStrictEqual([{ id: 1 }]);
  });

  it("compares each element of in and notIn as one jsonb value", async () => {
    await testDatabase.driver.execute(
      `insert into public.docs (id, doc) values (1, '[1,2]'), (2, '{"a":1}'), (3, '[[1],[2]]'), (4, '"[1,2]"'), (5, null)`,
    );
    const query = from(db.public.docs);

    const hits = await client.all(
      query.where((d) => d.doc.in([[1, 2], { a: 1 }, [[1], [2]]])).pick("id"),
    );
    const misses = await client.all(
      query.where((d) => d.doc.notIn([[1, 2], { a: 1 }, [[1], [2]]])).pick("id"),
    );

    expect(hits).toStrictEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(misses).toStrictEqual([{ id: 4 }]);
  });
});
