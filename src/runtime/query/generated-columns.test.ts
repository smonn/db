import { describe, expect, expectTypeOf, it } from "vitest";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { insert, type NewRow } from "./insert.ts";
import { sql } from "./sql.ts";
import type { update } from "./update.ts";

const db = defineDatabase({
  public: {
    lines: defineTable(
      (c) => ({
        id: c.integer().primaryKey(),
        qty: c.integer().notNull(),
        total: c.integer().notNull().generatedAs(),
        half: c.integer().generatedAs("virtual"),
      }),
      (t) => ({ generated: { total: sql`${t.qty} * 2`, half: sql`${t.qty} / 2` } }),
    ),
  },
});
const { lines } = db.public;

describe("a generated column in a write", () => {
  it("is not part of a new row", () => {
    expectTypeOf<keyof NewRow<typeof lines>>().toEqualTypeOf<"id" | "qty">();
    expectTypeOf<{ id: number; qty: number }>().toExtend<NewRow<typeof lines>>();
  });

  it("is left out of an insert, which can't name it", () => {
    expect(insert(lines).values({ id: 1, qty: 2 }).toSql().text).toBe(
      `insert into "public"."lines" ("id", "qty") values ($1, $2)`,
    );
    // @ts-expect-error -- Postgres generates total
    void insert(lines).values({ id: 1, qty: 2, total: 4 });
    // @ts-expect-error -- Postgres generates half
    void insert(lines).valuesMany([{ id: 1, qty: 2, half: 1 }]);
  });

  it("can't be set by an update or a conflict's update", () => {
    type Set = Parameters<ReturnType<typeof update<typeof lines>>["set"]>[0];
    expectTypeOf<keyof Set>().toEqualTypeOf<
      | "id"
      | "qty"
      | "total is generated always, so update can't set it"
      | "half is generated always, so update can't set it"
    >();
    void insert(lines)
      .values({ id: 1, qty: 2 })
      .onConflict((u) => [u.id])
      // @ts-expect-error -- Postgres generates total
      .doUpdate((_, excluded) => ({ total: excluded.total }));
  });
});
