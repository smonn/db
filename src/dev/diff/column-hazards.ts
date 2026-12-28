import { quoteIdentifier } from "../../runtime/internal/index.ts";
import { childrenOf, childrenOfKind, keyAt, type Catalog } from "../catalog/index.ts";
import { domainTypes, type DeclaredDomain } from "./domains.ts";
import { enumTypes } from "./enums.ts";
import { storageOf } from "./generation.ts";
import { retypeHazards, type OrderedHazards } from "./hazards.ts";
import type { Catalogs, Plan, Retype } from "./plan.ts";
import type { FactOf } from "./statements.ts";

export function columnRetypeHazards(
  { before, after }: Retype,
  { from, to }: Catalogs,
): OrderedHazards {
  return retypeHazards(
    before.payload.type,
    after.payload.type,
    enumTypes(from, to),
    domainTypes(from, to),
  );
}

/** The `type` clause of a retype, with the `using` an enum needs. */
export function retypeClause({ after, throughText }: Retype): string {
  const { type } = after.payload;
  return `type ${type}${throughText ? ` using ${quoteIdentifier(after.name)}::text::${type}` : ""}`;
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

/** Dropping a generated column loses data unless it comes back and recomputes its values. */
export function droppedGeneratedHazards(column: FactOf<"column">, plan: Plan): OrderedHazards {
  const fate = plan.columns.get(keyAt(column.parent, column.name));
  return fate?.fate === "rebuilt" && fate.recomputes ? [] : ["data_loss"];
}

/** A column with no default, identity, or expression of its own takes its domain's default. */
function domainFillsEachRow(domain: DeclaredDomain, takesDomainDefault: boolean): boolean {
  return domain.constrained || (takesDomainDefault && domain.volatileDefault);
}
