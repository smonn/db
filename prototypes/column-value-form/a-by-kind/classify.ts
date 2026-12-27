// PROTOTYPE, never merged. Variant A: every column is one of these kinds.
import { elementSqlType, type Subject } from "../shared.ts";

/** A domain is its base's kind, so only the ones whose forms differ from their base's appear. */
export type ScalarKind = "plain" | "json" | "jsonDomain" | "enum" | "enumDomain";
export type ArrayKind =
  | "array"
  | "jsonArray"
  | "enumArray"
  | "domainArray"
  /** Over a base whose postgres.js serializer rewrites array text. */
  | "rewrittenDomainArray"
  | "jsonDomainArray"
  | "enumDomainArray";
export type Kind = ScalarKind | ArrayKind;

type Family = "plain" | "rewritten" | "json";
/** Every type a factory writes; one missing here throws the first time a column of it is used. */
const families: Readonly<Record<string, Family>> = {
  text: "plain",
  varchar: "plain",
  smallint: "plain",
  integer: "plain",
  bigint: "plain",
  numeric: "plain",
  real: "plain",
  "double precision": "plain",
  uuid: "plain",
  date: "plain",
  timestamp: "plain",
  timestamptz: "plain",
  boolean: "rewritten",
  bytea: "rewritten",
  json: "json",
  jsonb: "json",
};

export function isArrayKind(kind: Kind): kind is ArrayKind {
  return kind.endsWith("rray");
}

export function classify(subject: Subject): Kind {
  const { array, enumType, domainType } = subject.definition.state;
  if (enumType !== undefined) return array ? "enumArray" : "enum";
  if (domainType?.base.enumType !== undefined) return array ? "enumDomainArray" : "enumDomain";
  const sqlType = elementSqlType(subject);
  const family = families[sqlType];
  if (family === undefined) throw new Error(`No kind for a column of type ${sqlType}`);
  if (domainType === undefined) {
    if (family === "json") return array ? "jsonArray" : "json";
    return array ? "array" : "plain";
  }
  if (family === "json") return array ? "jsonDomainArray" : "jsonDomain";
  if (!array) return "plain";
  return family === "rewritten" ? "rewrittenDomainArray" : "domainArray";
}
