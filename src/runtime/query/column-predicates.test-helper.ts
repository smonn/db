import type { SqlClass } from "../definition/index.ts";
import { hasComparison, type Case } from "./column-cases.test-helper.ts";
import type { ColumnRef, Expr } from "./index.ts";

type MatchRef = ColumnRef<unknown, SqlClass> &
  Partial<Pick<ColumnRef<unknown, "text">, "eq" | "lt">> &
  Partial<Pick<ColumnRef<unknown, "text">, "in" | "notIn" | "like" | "ilike">> &
  Partial<Pick<ColumnRef<unknown[], "text[]">, "includes">>;

type SamplePredicate = [
  name: string,
  match: (ref: MatchRef) => Expr<boolean | null> | undefined,
  ids: number[],
];

function lessThan(bound: Case["low"]) {
  return (r: MatchRef) => r.lt?.(bound);
}

export function predicates(kind: Case): SamplePredicate[] {
  const { low, high, group, element } = kind;
  const nullCheck: SamplePredicate = ["isNull", (r) => r.isNull(), [3]];
  if (!hasComparison(kind)) return [nullCheck];
  const tests: SamplePredicate[] = [
    ["eq", (r) => r.eq?.(low), [2]],
    ["lt", lessThan(high), [2]],
    ["lt at low", lessThan(low), []],
    nullCheck,
  ];
  if (element === undefined) {
    tests.push(["in", (r) => r.in?.([low]), [2]], ["notIn", (r) => r.notIn?.([low]), [1, 4]]);
  } else {
    tests.push(["includes", (r) => r.includes?.(element), [1, 4]]);
  }
  if (group === "text") {
    tests.push(["like", (r) => r.like?.("a%"), [2]], ["ilike", (r) => r.ilike?.("B%"), [1, 4]]);
  }
  return tests;
}

export function expectedPredicateNames(group: Case["group"]): string[] {
  if (group === "json" || group === "json[]") return ["isNull"];
  const base = ["eq", "lt", "lt at low", "isNull"];
  if (group.endsWith("[]")) return [...base, "includes"];
  if (group === "text") return [...base, "in", "notIn", "like", "ilike"];
  return [...base, "in", "notIn"];
}
