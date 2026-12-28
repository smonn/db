import type { Catalog, Fact, Key } from "../catalog/index.ts";
import type { Plan } from "./plan.ts";

/**
 * `catalog` without the columns the plan rebuilds, the facts under them, and the facts that name
 * them, which `columnsNamed` reads off each fact.
 */
export function withoutRebuilt(
  catalog: Catalog,
  plan: Plan,
  columnsNamed: (fact: Fact) => readonly string[],
): Catalog {
  const rebuilt = [...plan.columns].filter(([, { fate }]) => fate === "rebuilt");
  const columns = rebuilt.map(([, { before }]) => before);
  const rebuiltKeys: ReadonlySet<Key | undefined> = new Set(rebuilt.map(([key]) => key));
  return new Map(
    [...catalog].filter(
      ([key, fact]) =>
        !rebuiltKeys.has(key) &&
        !rebuiltKeys.has(fact.parent) &&
        !columns.some(
          (column) => column.parent === fact.parent && columnsNamed(fact).includes(column.name),
        ),
    ),
  );
}
