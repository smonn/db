import { quoteIdentifier } from "../../runtime/internal/index.ts";
import { childrenOfKind, parentOf, qualified, type Catalog } from "../catalog/index.ts";
import { labelPosition, quoteLiteral } from "./enums.ts";
import { DOMAIN_SCAN_LOCK, type OrderedHazards } from "./hazards.ts";
import { renameSql } from "./rename-sql.ts";
import type { FactOf } from "./statements.ts";
import type { Catalogs, Steps, TypeTarget } from "./steps.ts";

const none = (): OrderedHazards => [];
// Only the catalog changes, but raw casts and code writing the old name break until they deploy.
const renamed = (): OrderedHazards => ["rename"];

function checkClause(check: FactOf<"domain check">): string {
  return `constraint ${quoteIdentifier(check.name)} check (${check.payload.expression})`;
}

/** Creates the domain whole, its checks included. */
function createDomain(domain: FactOf<"domain">, { to }: Catalogs): string {
  const { base, notNull, default: expression } = domain.payload;
  const parts = [`create domain ${qualified(domain, to)} as ${base}`];
  if (notNull) parts.push("not null");
  if (expression !== null) parts.push(`default (${expression})`);
  parts.push(...childrenOfKind(to, domain, "domain check").map((check) => checkClause(check)));
  return `${parts.join(" ")};`;
}

function alterDomain(fact: FactOf<"domain" | "domain check">, catalog: Catalog): string {
  const domain = fact.kind === "domain" ? fact : parentOf(catalog, fact);
  return `alter domain ${qualified(domain, catalog)}`;
}

/**
 * The statements for an enum, a domain, and a domain's checks. Each only changes the catalog,
 * but `SET NOT NULL` and a new check scan every column of the domain (ADR-0023). Generate never
 * adds a check `NOT VALID` and validates it after, which in one transaction only adds a step.
 */
export const TYPE_STEPS: Steps<keyof TypeTarget> = {
  "create enum": {
    walk: "none",
    render: (type, { to }) =>
      `create type ${qualified(type, to)} as enum (${type.payload.labels.map(quoteLiteral).join(", ")});`,
    hazards: none,
  },
  // Adding a label rewrites no row. Using it in the same transaction fails (55P04), which
  // `explainShadowError` words.
  "add enum value": {
    walk: "none",
    render: (fact, { to }, { before, label }) =>
      `alter type ${qualified(fact, to)} add value ${quoteLiteral(label)}${labelPosition(fact, before, label)};`,
    hazards: none,
  },
  "drop enum": {
    walk: "drop",
    render: (type, { from }) => `drop type ${qualified(type, from)};`,
    hazards: none,
  },
  "create domain": { walk: "none", render: createDomain, hazards: none },
  "alter domain default": {
    walk: "none",
    render: (domain, { to }) => {
      const expression = domain.payload.default;
      return `${alterDomain(domain, to)} ${expression === null ? "drop default" : `set default (${expression})`};`;
    },
    hazards: none,
  },
  "alter domain not null": {
    walk: "none",
    render: (domain, { to }) =>
      `${alterDomain(domain, to)} ${domain.payload.notNull ? "set" : "drop"} not null;`,
    hazards: ({ fact }) => (fact.payload.notNull ? DOMAIN_SCAN_LOCK : []),
  },
  "add domain check": {
    walk: "none",
    render: (check, { to }) => `${alterDomain(check, to)} add ${checkClause(check)};`,
    hazards: () => DOMAIN_SCAN_LOCK,
  },
  "drop domain check": {
    walk: "drop",
    render: (check, { from }) =>
      `${alterDomain(check, from)} drop constraint ${quoteIdentifier(check.name)};`,
    hazards: none,
  },
  "drop domain": {
    walk: "drop",
    render: (domain, { from }) => `drop domain ${qualified(domain, from)};`,
    hazards: none,
  },
  "rename enum": {
    walk: "none",
    render: (_type, _catalogs, { rename }) => renameSql(rename),
    hazards: renamed,
  },
  "rename enum label": {
    walk: "none",
    render: (_type, _catalogs, { rename }) => renameSql(rename),
    hazards: renamed,
  },
  "rename domain": {
    walk: "none",
    render: (_domain, _catalogs, { rename }) => renameSql(rename),
    hazards: renamed,
  },
  // A constraint's name is no API, so like a table's constraint it renames with no Hazard.
  "rename domain check": {
    walk: "none",
    render: (check, { to }, { was }) =>
      `${alterDomain(check, to)} rename constraint ${quoteIdentifier(was)} to ${quoteIdentifier(check.name)};`,
    hazards: none,
  },
  // The old type only changes name while its columns move off it, so no app code sees it.
  "rename replaced type": {
    walk: "rename",
    render: (type, { from }, { aside }) =>
      `alter type ${qualified(type, from)} rename to ${quoteIdentifier(aside)};`,
    hazards: none,
  },
  "drop replaced type": {
    walk: "drop",
    render: (type, { from }, { aside }) =>
      `drop type ${quoteIdentifier(parentOf(from, type).name)}.${quoteIdentifier(aside)};`,
    hazards: none,
  },
};
