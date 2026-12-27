import { expect, it } from "vitest";
import { defineTable } from "./definition.ts";
import type { ColumnFactories } from "./factories.ts";

const columns = (c: ColumnFactories) => ({ id: c.integer() });

const patterned = (): { name: string; [key: `name${string}`]: string } => ({
  name: "items",
  names: "typo",
});

type Indexed = { name: string; uniques: undefined; [key: `unique${string}`]: unknown };
const declaredTypo = (): { name: string } | Indexed => ({ name: "items", uniques: undefined });

it("allows a name even when another branch has a matching index signature", () => {
  type Empty = { [key: `name${string}`]: never };
  const load = (extras: { name: string } | Empty) => defineTable(columns, () => extras);
  expect(load({ name: "items" }).explicitName).toBe("items");
  expect(load({}).explicitName).toBeUndefined();
});

it("checks the actual key from an index signature at load", () => {
  expect(() => defineTable(columns, patterned)).toThrow('second callback does not take "names"');
});

it("rejects a declared typo even when a matching index signature covers it", () => {
  expect(() => {
    // @ts-expect-error -- one branch declares the unknown key.
    defineTable(columns, declaredTypo);
  }).toThrow('second callback does not take "uniques"');
});
