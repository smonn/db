// PROTOTYPE, never merged. Variant A: what each kind does in each use, in one table.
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
import type { ArrayKind, ScalarKind } from "./classify.ts";

/** How a use reads the column. */
type Read = (subject: Subject, column: Fragment) => Fragment;
/** How a use writes its operand. */
type Write = (subject: Subject, operand: unknown) => Fragment;
/** The type Postgres needs on both sides; undefined where it compares the whole SQL type class. */
type Identity = (subject: Subject) => unknown;
type Decode = (subject: Subject, value: unknown) => unknown;

type SharedForms = {
  readonly assign: Write;
  readonly compare: readonly [Read, Write];
  readonly compareColumn: readonly [Read, Identity];
  readonly isNull: Read;
  readonly orderBy: Read;
  readonly output: readonly [Read, Decode];
};
export type ScalarForms = SharedForms & {
  readonly in: readonly [Read, Write];
  readonly pattern: readonly [Read, Write];
};
export type ArrayForms = SharedForms & { readonly includes: readonly [Read, Write] };

const bare: Read = (_subject, column) => column;
const asText: Read = (_subject, column) => fragment`${column}::text`;
const asEnum: Read = (subject, column) => fragment`${column}::${namedType(subject, "enum")}`;
const asEnumArray: Read = (subject, column) => fragment`${column}::${namedType(subject, "enum")}[]`;

const value: Write = (subject, operand) => fragment`${encode(subject, operand)}`;
const pattern: Write = (_subject, operand) => fragment`${operand}`;

const jsonb = (text: string | null): Fragment => fragment`${text}::text::jsonb`;
const json: Write = (subject, operand) => {
  const base = encode(subject, operand) ?? null;
  return jsonb(base === null ? null : jsonText(subject, base));
};
/** `undefined` throws here, where a plain jsonb column writes NULL. */
const assignedJsonDomain: Write = (subject, operand) => {
  const base = encode(subject, operand);
  return jsonb(base === null ? null : jsonText(subject, base));
};
/** `undefined` goes to the driver, which refuses it. */
const comparedJsonDomain: Write = (subject, operand) =>
  encode(subject, operand) === undefined ? fragment`${undefined}` : json(subject, operand);

type Element = (subject: Subject, element: unknown) => unknown;
const jsonElement: Element = (subject, element) => {
  const base = encode(subject, element);
  return base === null || base === undefined ? base : jsonText(subject, base);
};
const text = (element: Element) => (subject: Subject, operand: unknown) =>
  Array.isArray(operand)
    ? arrayText(
        subject,
        operand.map((item) => element(subject, item)),
      )
    : encode(subject, operand);
const list =
  (element: Element): Write =>
  (subject, operand) =>
    fragment`${text(element)(subject, operand)}`;
const assignedDomains =
  (element: Element): Write =>
  (subject, operand) => {
    const base = elementSqlType(subject);
    return fragment`${list(element)(subject, operand)}::text::${verbatim(base === "json" ? "jsonb" : base)}[]`;
  };
const comparedDomains =
  (element: Element): Write =>
  (subject, operand) =>
    fragment`${list(element)(subject, operand)}::text::${namedType(subject, "domain")}[]`;

const anyOfClass: Identity = () => undefined;
const ownEnum: Identity = ({ definition: { state } }) =>
  state.enumType ?? state.domainType?.base.enumType;
const ownDomain: Identity = ({ definition }) => definition.state.domainType;
const ownType: Identity = elementSqlType;

const items: Decode = (subject, output) =>
  Array.isArray(output)
    ? output.map((item: unknown) => decode(subject, item))
    : decode(subject, output);
const itemsOfText: Decode = (subject, output) => items(subject, readArrayText(subject, output));

/**
 * No row spreads another. A spread would answer a new use with the other kind's form and never say
 * so, which is how `includes` missed the cast #892 gave `eq`.
 */
export const scalars: Readonly<Record<ScalarKind, ScalarForms>> = {
  plain: {
    assign: value,
    compare: [bare, value],
    compareColumn: [bare, anyOfClass],
    in: [bare, list(encode)],
    pattern: [bare, pattern],
    isNull: bare,
    orderBy: bare,
    output: [bare, decode],
  },
  json: {
    assign: json,
    compare: [bare, json],
    compareColumn: [bare, anyOfClass],
    in: [bare, list(jsonElement)],
    pattern: [bare, pattern],
    isNull: bare,
    orderBy: bare,
    output: [bare, decode],
  },
  jsonDomain: {
    assign: assignedJsonDomain,
    compare: [bare, comparedJsonDomain],
    compareColumn: [bare, anyOfClass],
    in: [bare, list(jsonElement)],
    pattern: [bare, pattern],
    isNull: bare,
    orderBy: bare,
    output: [bare, decode],
  },
  enum: {
    assign: value,
    compare: [bare, value],
    compareColumn: [bare, ownEnum],
    in: [bare, list(encode)],
    pattern: [bare, pattern],
    isNull: bare,
    orderBy: bare,
    output: [bare, decode],
  },
  // Postgres has no operator for a domain over an enum, not even with itself (#892).
  enumDomain: {
    assign: value,
    compare: [asEnum, value],
    compareColumn: [asEnum, ownEnum],
    in: [asEnum, list(encode)],
    pattern: [bare, pattern],
    isNull: bare,
    orderBy: bare,
    output: [bare, decode],
  },
};

export const arrays: Readonly<Record<ArrayKind, ArrayForms>> = {
  array: {
    assign: list(encode),
    compare: [bare, list(encode)],
    compareColumn: [bare, ownType],
    includes: [bare, value],
    isNull: bare,
    orderBy: bare,
    output: [bare, items],
  },
  jsonArray: {
    assign: list(jsonElement),
    compare: [bare, list(jsonElement)],
    compareColumn: [bare, ownType],
    includes: [bare, json],
    isNull: bare,
    orderBy: bare,
    output: [bare, items],
  },
  enumArray: {
    assign: list(encode),
    compare: [bare, list(encode)],
    compareColumn: [bare, ownEnum],
    includes: [bare, value],
    isNull: bare,
    orderBy: bare,
    output: [asText, itemsOfText],
  },
  domainArray: {
    assign: list(encode),
    compare: [bare, list(encode)],
    compareColumn: [bare, ownDomain],
    includes: [bare, value],
    isNull: bare,
    orderBy: bare,
    output: [asText, itemsOfText],
  },
  rewrittenDomainArray: {
    assign: assignedDomains(encode),
    compare: [bare, comparedDomains(encode)],
    compareColumn: [bare, ownDomain],
    includes: [bare, value],
    isNull: bare,
    orderBy: bare,
    output: [asText, itemsOfText],
  },
  jsonDomainArray: {
    assign: assignedDomains(jsonElement),
    compare: [bare, comparedDomains(jsonElement)],
    compareColumn: [bare, ownDomain],
    includes: [bare, comparedJsonDomain],
    isNull: bare,
    orderBy: bare,
    output: [asText, itemsOfText],
  },
  // Arrays compare as the declared type, but `includes` meets the element, which has no operator (#1011).
  enumDomainArray: {
    assign: list(encode),
    compare: [bare, list(encode)],
    compareColumn: [bare, ownDomain],
    includes: [asEnumArray, value],
    isNull: bare,
    orderBy: bare,
    output: [asText, itemsOfText],
  },
};
