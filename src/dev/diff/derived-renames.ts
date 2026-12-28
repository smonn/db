import { quoteIdentifier } from "../../runtime/internal/index.ts";
import { namesOf, type Catalog, type Fact } from "../catalog/index.ts";
import { alterTable } from "./statements.ts";
import { step } from "./steps.ts";

function schemaOf(fact: Fact, catalog: Catalog): string {
  return quoteIdentifier(namesOf(catalog, fact)[0] ?? fact.name);
}

/**
 * The renames of the names a table or column rename leaves stale (ADR-0024). A constraint's,
 * index's, or sequence's name is no API, and each statement only changes the catalog, so none
 * carries a Hazard.
 */
export const DERIVED_STEPS = {
  "rename constraint": step<"primary key" | "unique" | "foreign key", { readonly was: string }>({
    walk: "none",
    render: (key, { to }, { was }) =>
      `${alterTable(key, to)} rename constraint ${quoteIdentifier(was)} to ${quoteIdentifier(key.name)};`,
    hazards: () => [],
  }),
  "rename index": step<"index", { readonly was: string }>({
    walk: "none",
    render: (index, { to }, { was }) =>
      `alter index ${schemaOf(index, to)}.${quoteIdentifier(was)} rename to ${quoteIdentifier(index.name)};`,
    hazards: () => [],
  }),
  "rename sequence": step<"identity", { readonly was: string }>({
    walk: "none",
    render: (identity, { to }, { was }) =>
      `alter sequence ${schemaOf(identity, to)}.${quoteIdentifier(was)} rename to ${quoteIdentifier(identity.payload.sequence)};`,
    hazards: () => [],
  }),
};
