import type { FactOf } from "./statements.ts";
import {
  childrenOfKind,
  keyAt,
  type Catalog,
  type Fact,
  type GeneratedPayload,
  type Key,
} from "../catalog/index.ts";

type Column = FactOf<"column">;

/** How the column stores its generation expression, or `undefined` when it isn't generated. */
export function storageOf(catalog: Catalog, column: Fact): GeneratedPayload["storage"] | undefined {
  return childrenOfKind(catalog, column, "generated")[0]?.payload.storage;
}

/** The keys of the columns of its table that the column's generation expression reads, if any. */
export function readsOf(catalog: Catalog, column: Column): readonly Key[] {
  const reads = childrenOfKind(catalog, column, "generated")[0]?.payload.reads ?? [];
  return reads.map((name) => keyAt(column.parent, name));
}
