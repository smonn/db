import type { Domain } from "../../runtime/definition/index.ts";
import { MAX_NAME_BYTES, nameByteLength } from "../../runtime/internal/index.ts";
import { quoted, type CatalogBuilder } from "./catalog.ts";
import { elementType, type TypeNames } from "./column-type.ts";

function refuseCheckName(check: string, where: string): void {
  if (check === "") throw new Error(`${where} has an empty check name`);
  if (nameByteLength(check) > MAX_NAME_BYTES) {
    throw new Error(
      `${where} has the check ${JSON.stringify(check)}, which is over ${MAX_NAME_BYTES} bytes; Postgres would truncate it`,
    );
  }
}

/**
 * Adds the domain fact and one `domain check` fact per check. The default and checks keep the
 * Definition's text, and the default reads as not volatile: introspecting the Definition database
 * renders them as Postgres does and reads the default's volatility.
 */
export function addDomain(
  builder: CatalogBuilder,
  {
    schema,
    name,
    names,
  }: { readonly schema: string; readonly name: string; readonly names: TypeNames },
  domain: Domain,
): void {
  builder.domain(schema, name, {
    base: elementType(
      { domainType: undefined, ...domain.base },
      names,
      `Domain ${quoted([schema, name])}`,
    ),
    notNull: domain.notNull,
    default: domain.default ?? null,
    defaultVolatile: false,
  });
  for (const [check, expression] of Object.entries(domain.checks)) {
    refuseCheckName(check, `Domain ${quoted([schema, name])}`);
    builder.domainCheck(schema, name, check, { expression });
  }
}
