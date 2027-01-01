import type { SqlClass } from "../definition/index.ts";
import { isExpr, type Expr } from "./expr.ts";
import type { JsonbGuard } from "./value-forms.ts";

type JsonbClass = "jsonb" | "jsonb[]";
type Levels = [1, 2, 3, 4, 5, 6, 7, 8];

/**
 * `true` when a ref or an expression is visible within eight levels of `T`, else `never`. The cap
 * keeps recursive types cheap; rendering checks every level. The tuples in the `any` test let an
 * operand of a generic type pass `JsonbOperand`.
 */
type HoldsQuery<T, Ref, Depth extends readonly unknown[] = Levels> = [0] extends [1 & T]
  ? never
  : T extends Ref | Expr
    ? true
    : Depth extends readonly [unknown, ...infer Rest]
      ? T extends readonly (infer E)[]
        ? HoldsQuery<E, Ref, Rest>
        : T extends object
          ? { [K in keyof T]-?: HoldsQuery<T[K], Ref, Rest> }[keyof T]
          : never
      : never;

type Misuse = { readonly "use sql.expr to compare jsonb with a column or expression": never };

/**
 * Intersected with a parameter, refuses a jsonb value that holds a ref or an expression. `O` infers
 * through the refusing branch; a valid value leaves `unknown`, which keeps excess property checks.
 */
export type JsonbOperand<O, S extends SqlClass, Ref> = [true] extends [
  [Extract<S, JsonbClass>] extends [never] ? never : HoldsQuery<O, Ref>,
]
  ? O & Misuse
  : unknown;

// A getter runs only for the codec, so read descriptors.
function contents(value: object): Iterable<unknown> {
  if (value instanceof Map || value instanceof Set) return value;
  return Object.values(Object.getOwnPropertyDescriptors(value))
    .filter(({ enumerable }) => enumerable === true)
    .map((property): unknown => property.value);
}

export function jsonbGuard(isRef: (value: unknown) => boolean): JsonbGuard {
  const refuse = (value: unknown) => {
    if (isExpr(value) || isRef(value)) {
      throw new TypeError("Use sql.expr to compare a JSONB value with a SQL expression or column");
    }
  };
  return {
    operand: (value) => {
      // A Set visits what is added while it iterates, and each object once, so a cycle ends.
      const found = new Set([value]);
      for (const item of found) {
        refuse(item);
        if (typeof item !== "object" || item === null || ArrayBuffer.isView(item)) continue;
        for (const child of contents(item)) found.add(child);
      }
    },
    replacer: (_key, value) => {
      refuse(value);
      return value;
    },
  };
}
