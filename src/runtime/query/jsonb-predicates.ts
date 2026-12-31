import type { JsonReplacer } from "./array-text.ts";
import { isExpr, type Expr } from "./expr.ts";

// Stop at a repeated type so a recursive JSON type can still be a value.
type QueryPart<T, Ref, Seen = never> = T extends Ref | Expr
  ? T
  : T extends Seen
    ? never
    : T extends readonly (infer E)[]
      ? QueryPart<E, Ref, Seen | T>
      : T extends object
        ? { [K in keyof T]-?: QueryPart<T[K], Ref, Seen | T> }[keyof T]
        : never;

type ValueOnly<T, Ref> = [QueryPart<T, Ref>] extends [never] ? unknown : never;
type Match<V, Ref, R> = <T extends V>(value: T & ValueOnly<T, Ref>) => R;
type Comparison<V> = Expr<boolean | (null extends V ? null : never)>;
type ColumnValue<T> = T extends { readonly "~value"?: infer V } ? V : never;
type Compare<V, Ref, Compatible> = <O extends NonNullable<V> | Compatible>(
  operand: O & ValueOnly<Exclude<O, Compatible>, Ref>,
) => Comparison<V | ColumnValue<Extract<O, Compatible>>>;

type Element<V> = NonNullable<V> extends readonly (infer E)[] ? NonNullable<E> : never;
export type Broad<V> = object extends V
  ? keyof NonNullable<V> extends never
    ? true
    : false
  : false;

// Inferring an operand bypasses excess property checks. Keep the declared methods on typed documents.
export type JsonbPredicates<V, S, Ref, Declared> = [S] extends ["jsonb"] | ["jsonb[]"]
  ? Broad<[S] extends ["jsonb"] ? V : Element<V>> extends true
    ? Record<
        "eq" | "ne" | "lt" | "lte" | "gt" | "gte",
        Compare<V, Ref, Ref & { readonly "~class": S }>
      > &
        ([S] extends ["jsonb"]
          ? Record<"in" | "notIn", Match<readonly NonNullable<V>[], Ref, Comparison<V>>>
          : { includes: Match<Element<V>, Ref, Expr<boolean | null>> })
    : Declared
  : Declared;

// Check what JSON.stringify actually visits, including the result of toJSON and getters.
export function jsonbReplacer(refOf: (value: unknown) => unknown): JsonReplacer {
  return (_key, value) => {
    if (isExpr(value) || refOf(value) !== undefined) {
      throw new TypeError("Use sql.expr to compare a JSONB value with a SQL expression or column");
    }
    return value;
  };
}
