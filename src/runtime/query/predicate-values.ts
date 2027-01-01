import type { SqlClass } from "../definition/index.ts";
import { isExpr, type Expr } from "./expr.ts";
import type { ValueGuard } from "./value-forms.ts";

type JsonbClass = "jsonb" | "jsonb[]";
type Levels = [1, 2, 3, 4, 5, 6, 7, 8];

/**
 * `true` when a ref or an expression is visible within eight levels of `T`, else `never`. It looks
 * in arrays and in the objects `Open` covers. The cap keeps recursive types cheap; rendering checks
 * every level. The tuples in the `any` test let an operand of a generic type pass `ValueOperand`.
 */
type HoldsQuery<T, Ref, Open, Depth extends readonly unknown[] = Levels> = [0] extends [1 & T]
  ? never
  : T extends Ref | Expr
    ? true
    : Depth extends readonly [unknown, ...infer Rest]
      ? T extends readonly (infer E)[]
        ? HoldsQuery<E, Ref, Open, Rest>
        : T extends Open
          ? { [K in keyof T]-?: HoldsQuery<T[K], Ref, Open, Rest> }[keyof T]
          : never
      : never;

type Misuse<S extends SqlClass> = [Extract<S, JsonbClass>] extends [never]
  ? { readonly "compare a column directly, or use sql.expr for an expression": never }
  : { readonly "use sql.expr to compare jsonb with a column or expression": never };

/**
 * Intersected with a parameter, refuses a value that is or holds a ref or an expression. Only jsonb
 * looks inside an object, since a codec on another type decides what its object means. `O` infers
 * through the refusing branch; a valid value leaves `unknown`, which keeps excess property checks.
 */
export type ValueOperand<O, S extends SqlClass, Ref> = [true] extends [
  HoldsQuery<O, Ref, [Extract<S, JsonbClass>] extends [never] ? never : object>,
]
  ? O & Misuse<S>
  : unknown;

// A getter runs only for the codec, so read descriptors.
function contents(value: unknown): Iterable<unknown> | undefined {
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return undefined;
  if (value instanceof Map || value instanceof Set) return value;
  return Object.values(Object.getOwnPropertyDescriptors(value))
    .filter(({ enumerable }) => enumerable === true)
    .map((property): unknown => property.value);
}

// Read by index, as a codec does, and leave a getter unread, since a second read can differ.
function items(value: unknown): readonly unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return Array.from(
    { length: value.length },
    (_, index): unknown => Reflect.getOwnPropertyDescriptor(value, index)?.value,
  );
}

function jsonbMisuse(): TypeError {
  return new TypeError("Use sql.expr to compare a JSONB value with a SQL expression or column");
}

export function valueGuard(isRef: (value: unknown) => boolean): ValueGuard {
  const isQuery = (value: unknown) => isExpr(value) || isRef(value);
  const reaches = (value: unknown, inside: typeof contents) => {
    // A Set visits what is added while it iterates, and each object once, so a cycle ends.
    const found = new Set([value]);
    for (const item of found) {
      if (isQuery(item)) return true;
      const children = inside(item);
      if (children === undefined) continue;
      for (const child of children) found.add(child);
    }
    return false;
  };
  return {
    holdsQuery: (value) => reaches(value, items),
    document: (value) => {
      if (reaches(value, contents)) throw jsonbMisuse();
    },
    replacer: (_key, value) => {
      if (isQuery(value)) throw jsonbMisuse();
      return value;
    },
  };
}
