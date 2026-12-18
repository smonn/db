import { describe, expect, it } from "vitest";
import { defineDatabase } from "./database.ts";
import { defineTable } from "./definition.ts";

describe("a composite foreign key onto a unique entry", () => {
  it("declares a composite foreign key to another table's unique entry, in any column order", () => {
    const routes = defineTable(
      (c) => ({ id: c.integer().primaryKey(), from: c.text().notNull(), to: c.text().notNull() }),
      (t) => ({ unique: [{ columns: [t.from, t.to] }] }),
    );
    const trips = defineTable(
      (c) => ({ to: c.text(), from: c.text() }),
      (t) => ({
        foreignKeys: [
          {
            columns: [t.to, t.from],
            references: () => [routes.columns.to, routes.columns.from],
          },
        ],
      }),
    );
    const db = defineDatabase({ public: { routes, trips } });

    expect(db.public.trips.foreignKeys[0]).toMatchObject({
      columns: ["to", "from"],
      target: { schema: "public", table: "routes", columns: ["to", "from"] },
    });
  });

  it("declares a composite self reference to the table's own unique entry", () => {
    const parts = defineTable(
      (c) => ({
        id: c.integer().primaryKey(),
        a: c.integer().notNull(),
        b: c.integer().notNull(),
        parent_a: c.integer(),
        parent_b: c.integer(),
      }),
      (t) => ({
        unique: [{ columns: [t.a, t.b] }],
        foreignKeys: [{ columns: [t.parent_a, t.parent_b], references: [t.a, t.b] }],
      }),
    );
    const db = defineDatabase({ public: { parts } });

    expect(db.public.parts.foreignKeys[0]).toMatchObject({
      target: { schema: "public", table: "parts", columns: ["a", "b"] },
    });
  });

  it("refuses a target that covers only part of a unique entry, on a table with no primary key", () => {
    const legs = defineTable(
      (c) => ({ a: c.integer().notNull(), b: c.integer().notNull(), c: c.integer().notNull() }),
      (t) => ({ unique: [{ columns: [t.a, t.b, t.c], nullsNotDistinct: true }] }),
    );
    const hops = defineTable(
      (c) => ({ a: c.integer(), b: c.integer() }),
      (t) => ({
        foreignKeys: [{ columns: [t.a, t.b], references: () => [legs.columns.a, legs.columns.b] }],
      }),
    );

    expect(() => defineDatabase({ public: { legs, hops } })).toThrow(
      'the foreign key on "public"."hops" ("a", "b") points at "public"."legs" ("a", "b"), which is not the primary key or a unique entry of "public"."legs"',
    );
  });
});
