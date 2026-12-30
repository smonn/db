import { expectTypeOf, it } from "vitest";
import type { Expr } from "./expr.ts";
import type { and, not, or, Predicate } from "./refs.ts";

it("refuses type arguments that hide a nullable operand", () => {
  type Nullable = Expr<boolean | null>;
  expectTypeOf<[Predicate, Nullable]>().not.toExtend<Parameters<typeof and<boolean>>>();
  expectTypeOf<[Nullable, Predicate]>().not.toExtend<Parameters<typeof or<boolean>>>();
  expectTypeOf<[Nullable]>().not.toExtend<Parameters<typeof not<boolean>>>();
});
