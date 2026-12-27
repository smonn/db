// PROTOTYPE, never merged. Variant B: a column's forms are what these rules add up to.
import { fragment, verbatim, type Fragment } from "../../../src/runtime/sql/index.ts";
import {
  arrayText,
  decode,
  elementSqlType,
  encode,
  jsonText,
  namedType,
  readArrayText,
  type Subject,
} from "../shared.ts";

/** What meets the column: a value of its own type, a list of them, one element, or a pattern. */
export type Meets = "value" | "list" | "element" | "pattern";

const jsonTypes = new Set(["json", "jsonb"]);
const isJson = (subject: Subject): boolean => jsonTypes.has(elementSqlType(subject));

/** Rule 1: a JSON value is written as JSON text, since a driver types a bare boolean as `bool`. */
function jsonRule(subject: Subject, base: unknown): unknown {
  return base === null || !isJson(subject) ? base : jsonText(subject, base);
}

/** Bases whose postgres.js serializer rewrites text already written, once it has loaded the domain. */
const rewritten = new Set(["json", "jsonb", "bytea", "boolean"]);

/**
 * Rule 2: the cast that keeps postgres.js from typing the param. JSON text needs one alone; an
 * array of a domain over a rewritten base needs one whole, as its base to assign and as the
 * domain to compare, since arrays compare only with the identical type.
 */
function castRule(subject: Subject, meets: Meets | "assignment"): Fragment | undefined {
  const { array, domainType } = subject.definition.state;
  const base = elementSqlType(subject);
  if (meets === "list") return undefined;
  if (!array || meets === "element") return isJson(subject) ? fragment`jsonb` : undefined;
  if (domainType === undefined || !rewritten.has(base)) return undefined;
  if (meets === "value") return fragment`${namedType(subject, "domain")}[]`;
  return fragment`${verbatim(base === "json" ? "jsonb" : base)}[]`;
}

/** Codec, then JSON text, then array text, then the cast: one order for every operand. */
export function operandSql(
  subject: Subject,
  meets: Meets | "assignment",
  operand: unknown,
): Fragment {
  if (meets === "pattern") return fragment`${operand}`;
  const { array, domainType } = subject.definition.state;
  const cast = castRule(subject, meets);
  if ((meets === "list" || (array && meets !== "element")) && Array.isArray(operand)) {
    const elements = operand.map((item: unknown) => {
      const base = encode(subject, item);
      return base === undefined ? base : jsonRule(subject, base);
    });
    const text = arrayText(subject, elements);
    return cast === undefined ? fragment`${text}` : fragment`${text}::text::${cast}`;
  }
  const base = encode(subject, operand);
  if (cast === undefined) return fragment`${base}`;
  const whole = array && meets !== "element";
  // `undefined` is NULL to a plain jsonb column, and to a domain the driver's to refuse.
  if (base === undefined && !whole && domainType === undefined)
    return fragment`${null}::text::${cast}`;
  if (base === undefined && !whole && meets !== "assignment") return fragment`${base}`;
  // NULL for a whole array column takes the cast with nothing written.
  const text = whole ? base : jsonRule(subject, base);
  return fragment`${text}::text::${cast}`;
}

/**
 * Rule 3: a domain over an enum is read as its enum wherever an operator resolves on it, since
 * Postgres has none for the domain. An operator that takes an array whole resolves on the array.
 * The type both sides of a comparison must share follows from the same answer.
 */
export function seenBy(
  subject: Subject,
  meets: Meets,
): { readonly type: unknown; readonly relabel: (column: Fragment) => Fragment } {
  const { array, domainType, enumType } = subject.definition.state;
  const whole = array && meets !== "element";
  if (meets !== "pattern" && !whole && domainType?.base.enumType !== undefined) {
    return {
      type: domainType.base.enumType,
      relabel: (column) =>
        fragment`${column}::${namedType(subject, "enum")}${verbatim(array ? "[]" : "")}`,
    };
  }
  const type = array ? (domainType ?? enumType ?? elementSqlType(subject)) : enumType;
  return { type, relabel: (column) => column };
}

/** Rule 4: an enum or domain array is selected as text, since the driver can't know its OID (ADR-0023). */
const readsAsText = ({ definition: { state } }: Subject): boolean =>
  state.array && (state.enumType !== undefined || state.domainType !== undefined);

export function outputSql(subject: Subject, column: Fragment): Fragment {
  return readsAsText(subject) ? fragment`${column}::text` : column;
}

/** The operand's order backwards: array text, then the Codec. */
export function decodeOutput(subject: Subject, output: unknown): unknown {
  const value = readsAsText(subject) ? readArrayText(subject, output) : output;
  return subject.definition.state.array && Array.isArray(value)
    ? value.map((item: unknown) => decode(subject, item))
    : decode(subject, value);
}
