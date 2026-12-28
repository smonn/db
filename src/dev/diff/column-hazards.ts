import { childrenOf, childrenOfKind, type Catalog } from "../catalog/index.ts";
import { domainTypes, type DeclaredDomain } from "./domains.ts";
import { enumTypes } from "./enums.ts";
import { storageOf } from "./generation.ts";
import type { OrderedHazards } from "./hazards.ts";
import { retypeOf, type Retype } from "./retype.ts";
import type { FactOf } from "./statements.ts";
import type { Catalogs } from "./steps.ts";

/** What retyping `before` to `after` means, a column as `from` and as `to` have it. */
export function columnRetype(
  before: FactOf<"column">,
  after: FactOf<"column">,
  { from, to }: Catalogs,
): Retype {
  return retypeOf(
    before.payload.type,
    after.payload.type,
    enumTypes(from, to),
    domainTypes(from, to),
  );
}

/**
 * Whether adding `column` writes every row: an identity fills each from its sequence, as a
 * volatile default does, its own or its domain's, a stored expression computes each, and a
 * constrained domain checks each.
 */
export function fillsEachRow(column: FactOf<"column">, to: Catalog): boolean {
  const children = childrenOf(to, column);
  const domain = domainTypes(to).get(column.payload.type);
  if (domain !== undefined && domainFillsEachRow(domain, children.length === 0)) return true;
  return (
    childrenOfKind(to, column, "identity").length > 0 ||
    childrenOfKind(to, column, "default").some((fact) => fact.payload.volatile) ||
    storageOf(to, column) === "stored"
  );
}

/**
 * Dropping a generated column loses data unless `to` adds it back with an expression, which
 * computes the same values from the columns it reads.
 */
export function droppedGeneratedHazards(column: FactOf<"column">, to: Catalog): OrderedHazards {
  return storageOf(to, column) === undefined ? ["data_loss"] : [];
}

/** A column with no default, identity, or expression of its own takes its domain's default. */
function domainFillsEachRow(domain: DeclaredDomain, takesDomainDefault: boolean): boolean {
  return domain.constrained || (takesDomainDefault && domain.volatileDefault);
}
