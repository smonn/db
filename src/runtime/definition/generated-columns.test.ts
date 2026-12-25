import { describe, expect, expectTypeOf, it } from "vitest";
import { sql } from "../query/index.ts";
import {
  defineDatabase,
  defineTable,
  sqlDefinition,
  type ColumnFactories,
  type Row,
} from "./index.ts";

const priced = () =>
  defineTable(
    (c) => ({
      price: c.integer().notNull(),
      qty: c.integer().notNull(),
      total: c.integer().generatedAs(),
      half: c.integer().generatedAs("virtual"),
    }),
    (t) => ({ generated: { total: sql`${t.price} * ${t.qty}`, half: sql`${t.price} / 2` } }),
  );

describe("a generated column", () => {
  it("is stored unless .generatedAs() says virtual", () => {
    const t = priced();

    expect(t.columns.total.state.generation).toBe("stored");
    expect(t.columns.half.state.generation).toBe("virtual");
    expect(t.columns.price.state.generation).toBeUndefined();
  });

  it("keeps its expression from the second callback, each column quoted", () => {
    expect(priced().generations).toStrictEqual({
      total: { expression: `"price" * "qty"`, reads: ["price", "qty"] },
      half: { expression: `"price" / 2`, reads: ["price"] },
    });
  });

  it("names the columns in SQL once casing maps the keys", () => {
    const db = defineDatabase(
      {
        public: {
          lines: defineTable(
            (c) => ({ unitPrice: c.integer(), lineTotal: c.integer().generatedAs() }),
            (t) => ({ generated: { lineTotal: sql`${t.unitPrice} * 2` } }),
          ),
        },
      },
      { casing: "snake_case" },
    );
    expect(sqlDefinition(db)).toMatchObject({
      public: {
        lines: {
          generations: { line_total: { expression: `"unit_price" * 2`, reads: ["unit_price"] } },
        },
      },
    });
  });

  it("is in the row type like any column", () => {
    expectTypeOf<Row<ReturnType<typeof priced>>>().toEqualTypeOf<{
      price: number;
      qty: number;
      total: number | null;
      half: number | null;
    }>();
  });

  it("takes no default or identity, which Postgres refuses beside an expression", () => {
    type Int = ReturnType<ColumnFactories["integer"]>;
    type Marked = ReturnType<Int["generatedAs"]>;

    expectTypeOf<Marked>().not.toHaveProperty("default");
    expectTypeOf<Marked>().not.toHaveProperty("identity");
    expectTypeOf<ReturnType<Int["default"]>>().not.toHaveProperty("generatedAs");
    expectTypeOf<ReturnType<Int["identity"]>>().not.toHaveProperty("generatedAs");
  });

  it("needs the second callback to give every marked column an expression", () => {
    // @ts-expect-error -- the second callback is required with a marked column
    expect(() => defineTable((c) => ({ a: c.integer(), b: c.integer().generatedAs() }))).toThrow(
      `Column "b" calls generatedAs() but the table's second callback gives it no expression under generated`,
    );
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer(), b: c.integer().generatedAs() }),
        // @ts-expect-error -- generated must name b
        () => ({ generated: {} }),
      ),
    ).toThrow(
      `Column "b" calls generatedAs() but the table's second callback gives it no expression under generated`,
    );
  });

  it("refuses an expression for a column that isn't marked, or isn't a column", () => {
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer(), b: c.integer() }),
        // @ts-expect-error -- b is not marked
        (t) => ({ generated: { b: sql`${t.a} + 1` } }),
      ),
    ).toThrow(
      `The table's generated gives an expression for "b", which doesn't call generatedAs()`,
    );
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer() }),
        // @ts-expect-error -- z is not a column
        (t) => ({ generated: { z: sql`${t.a} + 1` } }),
      ),
    ).toThrow(`The table's generated gives an expression for "z", which is not a column`);
  });

  it("takes a parameterless second callback, as it takes one with a parameter", () => {
    const table = defineTable(
      (c) => ({ a: c.integer(), b: c.text().generatedAs() }),
      () => ({ generated: { b: sql`'a'` } }),
    );

    expect(table.generations).toStrictEqual({ b: { expression: `'a'`, reads: [] } });
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer(), b: c.integer() }),
        // @ts-expect-error -- b is not marked
        () => ({ generated: { b: sql`'a'` } }),
      ),
    ).toThrow(
      `The table's generated gives an expression for "b", which doesn't call generatedAs()`,
    );
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer().generatedAs() }),
        // @ts-expect-error -- z is not a column
        () => ({ generated: { a: sql`'a'`, z: sql`'a'` } }),
      ),
    ).toThrow(`The table's generated gives an expression for "z", which is not a column`);
  });

  it("refuses a generated entry that isn't an object keyed by column", () => {
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer() }),
        // @ts-expect-error -- generated is keyed by column
        (t) => ({ generated: [sql`${t.a} + 1`] }),
      ),
    ).toThrow("The table's generated takes an object of sql expressions, keyed by column");
  });

  it.each([
    ["null", null],
    ["a string", "a"],
    ["a number", 1],
  ])("refuses %s as the generated entry", (_, generated) => {
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer() }),
        // @ts-expect-error -- generated is keyed by column
        () => ({ generated }),
      ),
    ).toThrow("The table's generated takes an object of sql expressions, keyed by column");
  });

  it("refuses an expression that isn't sql, or binds a value", () => {
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer(), b: c.integer().generatedAs() }),
        // @ts-expect-error -- a string is no sql expression
        () => ({ generated: { b: "a + 1" } }),
      ),
    ).toThrow(`The table's generated takes an sql expression for "b"`);
    expect(() =>
      defineTable(
        (c) => ({ a: c.integer(), b: c.integer().generatedAs() }),
        (t) => ({ generated: { b: sql`${t.a} + ${1}` } }),
      ),
    ).toThrow(
      "The table's generated takes column references in an sql expression, not values; write a literal in the SQL text",
    );
  });
});
