import { describe, expect, it } from "vitest";
import type { Spec } from "./convergence-specs.test-helper.ts";
import { documentedRefusal } from "./convergence.test-helper.ts";

const column = { array: false, notNull: false, default: undefined };
const table = (type: string): Spec["tables"][number] => ({
  name: "t0",
  columns: [{ name: "a", type, ...column }],
  primaryKey: undefined,
  uniques: [],
  indexes: [],
});
const from: Spec = { enums: [], domains: [], tables: [table("integer")] };
const to: Spec = { enums: [], domains: [], tables: [table("boolean")] };

const failure = (code: string, message: string): Error =>
  new Error(message, { cause: Object.assign(new Error(message), { code }) });

const mood = (labels: readonly string[]) => ({ name: "e0", labels });
const other = (type: string): Spec["tables"][number] => ({ ...table(type), name: "t1" });

describe("documentedRefusal", () => {
  it("accepts a retype with no implicit cast that generate writes no USING for", () => {
    const error = failure("42804", 'column "a" cannot be cast automatically to type boolean');
    expect(documentedRefusal(error, from, to)).toBe(true);
  });

  const swapping: Spec = { enums: [mood(["x", "y"])], domains: [], tables: [table("e0")] };
  const swapped: Spec = { enums: [mood(["y", "x"])], domains: [], tables: [table("e0")] };
  const uncast = failure("42804", 'column "a" cannot be cast automatically to type e0');

  it("rejects a retype generate writes USING for", () => {
    expect(documentedRefusal(uncast, swapping, swapped)).toBe(false);
  });

  it("reads the type from a failed Dev catch-up, which adds the way out after it", () => {
    const error = failure("42804", 'column "a" cannot be cast automatically to type boolean');
    const caughtUp = new Error(
      `the Dev database didn't catch up: ${error.message}; run smonndb reset`,
      { cause: error },
    );
    expect(documentedRefusal(caughtUp, from, to)).toBe(true);
  });

  it("rejects a cast that names no retyped column", () => {
    const error = failure("42804", 'column "a" cannot be cast automatically to type bigint');
    expect(documentedRefusal(error, from, to)).toBe(false);
  });

  it("accepts it when another table's column of that name and type gets no USING", () => {
    const before = { ...swapping, tables: [...swapping.tables, other("boolean")] };
    const after = { ...swapped, tables: [...swapped.tables, other("e0")] };
    expect(documentedRefusal(uncast, before, after)).toBe(true);
  });

  it("rejects a 42804 whose message names no cast", () => {
    const error = failure(
      "42804",
      'column "a" is of type integer but default expression is of type boolean',
    );
    expect(documentedRefusal(error, from, to)).toBe(false);
  });

  it("rejects an error with another code", () => {
    expect(documentedRefusal(failure("42P01", "relation missing"), from, to)).toBe(false);
  });
});
