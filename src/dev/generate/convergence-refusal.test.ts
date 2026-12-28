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

describe("documentedRefusal", () => {
  it("accepts a retype with no implicit cast that generate writes no USING for", () => {
    const error = failure("42804", 'column "a" cannot be cast automatically to type boolean');
    expect(documentedRefusal(error, from, to)).toBe(true);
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
