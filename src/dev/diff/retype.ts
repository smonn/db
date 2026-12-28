import { elementOf } from "../catalog/index.ts";
import {
  builtInRetypeHazards,
  HAZARD_KINDS,
  LOSS_AND_REWRITE,
  REWRITE,
  type OrderedHazards,
  type RetypeHazards,
} from "./hazards.ts";

/** What `retypeHazards` reads of a domain. */
export type DomainType = {
  /** As `format_type` spells it, like a column's `type`. */
  readonly base: string;
  /** NOT NULL or with a check, so a value moving onto it has to be checked. */
  readonly constrained: boolean;
};

type NamedTypes = {
  readonly enums: ReadonlySet<string>;
  readonly domains: ReadonlyMap<string, DomainType>;
};

/** What one change of a column's type means, which the `alter type` action carries. */
export type Retype = {
  /** The statement casts with `USING col::text::<type>`. */
  readonly using: boolean;
  readonly hazards: OrderedHazards;
  /** A foreign key on the column can stay through the change. */
  readonly keepsForeignKey: boolean;
};

/** `text`, `varchar`, and `char`, with or without a length, as `format_type` spells them. */
const STRING_TYPE = /^(?:text|character varying|character)(?:\(\d+\))?$/u;

/** The retype from `before` to `after`, with the enums and domains the catalogs declare. */
export function retypeOf(
  before: string,
  after: string,
  enums: ReadonlySet<string>,
  domains: ReadonlyMap<string, DomainType>,
): Retype {
  return {
    using: needsUsing(before, after, enums),
    hazards: retypeHazards(before, after, enums, domains),
    keepsForeignKey: familyOf(before) === familyOf(after),
  };
}

/**
 * The hazards of `alter column ... type` from `before` to `after`, with no `USING`. `enums` holds
 * the types spelled as enums, and `domains` each domain by its spelling. A type the diff doesn't
 * classify gets every hazard, since only a gate can say it is safe.
 */
export function retypeHazards(
  before: string,
  after: string,
  enums: ReadonlySet<string> = new Set(),
  domains: ReadonlyMap<string, DomainType> = new Map(),
): OrderedHazards {
  return typeHazards(before, after, { enums, domains });
}

function typeHazards(before: string, after: string, named: NamedTypes): RetypeHazards {
  const domain = domainRetypeHazards(before, after, named.domains);
  if (domain !== undefined) return domain;
  const fromElement = elementOf(before);
  const toElement = elementOf(after);
  if (fromElement !== undefined && toElement !== undefined) {
    return arrayRetypeHazards(fromElement, toElement, named);
  }
  return scalarHazards(before, after, named.enums);
}

// Scalar to array and back stay unparsed, which gets every hazard.
function scalarHazards(before: string, after: string, enums: ReadonlySet<string>): RetypeHazards {
  if (enums.has(before) || enums.has(after)) return enumRetypeHazards(before, after, enums);
  return builtInRetypeHazards(before, after);
}

/** The hazards of a retype that involves a domain; `undefined` when neither type is a domain. */
function domainRetypeHazards(
  before: string,
  after: string,
  domains: ReadonlyMap<string, DomainType>,
): RetypeHazards | undefined {
  const source = domains.get(before);
  const target = domains.get(after);
  if (source === undefined && target === undefined) return undefined;
  return domainPairHazards(before, after, source, target);
}

/**
 * A domain's values read as its base, so from a domain to its base, or to an unconstrained domain
 * over the same base, changes nothing, and to a constrained one checks every row. Any other pair
 * with a domain gets every hazard.
 */
function domainPairHazards(
  before: string,
  after: string,
  source: DomainType | undefined,
  target: DomainType | undefined,
): RetypeHazards {
  const value = source === undefined ? before : source.base;
  if (target === undefined) return value === after ? [] : HAZARD_KINDS;
  if (target.base !== value) return HAZARD_KINDS;
  return target.constrained ? REWRITE : [];
}

/**
 * Any change to an array's element type rewrites, even `varchar(20)[]` to `varchar(40)[]`, and
 * keeps the element pair's other hazards.
 */
function arrayRetypeHazards(from: string, to: string, named: NamedTypes): RetypeHazards {
  const hazards = typeHazards(from, to, named);
  if (hazards === HAZARD_KINDS) return HAZARD_KINDS;
  return hazards[0] === "data_loss" ? LOSS_AND_REWRITE : REWRITE;
}

/**
 * Text, varchar, char, or an enum to an enum, and an enum to text, varchar, or char, rewrite. A
 * row that fits no label fails the statement, so it loses nothing. Any other pair with an enum
 * gets every hazard.
 */
function enumRetypeHazards(
  before: string,
  after: string,
  enums: ReadonlySet<string>,
): RetypeHazards {
  const known = (type: string): boolean => enums.has(type) || STRING_TYPE.test(type);
  return known(before) && known(after) ? REWRITE : HAZARD_KINDS;
}

/**
 * Postgres has no implicit cast from a string type or an enum to an enum, nor between their arrays,
 * but every enum reads and writes as text, so the cast goes through it (ADR-0023). Any other pair
 * needs no cast or a hand edit.
 */
function needsUsing(before: string, after: string, enums: ReadonlySet<string>): boolean {
  if ((elementOf(before) === undefined) !== (elementOf(after) === undefined)) return false;
  const from = withoutArray(before);
  return (enums.has(from) || STRING_TYPE.test(from)) && enums.has(withoutArray(after));
}

const withoutArray = (type: string): string => elementOf(type) ?? type;

/**
 * Types Postgres compares across, so a retype within one leaves a foreign key in place: the
 * integers, and text with varchar. Any other type is its own, whatever its modifiers.
 */
const FAMILIES: readonly (readonly string[])[] = [
  ["smallint", "integer", "bigint"],
  ["text", "character varying"],
];

function familyOf(type: string): string {
  const base = type.replace(/\(.*\)$/u, "");
  return FAMILIES.find((family) => family.includes(base))?.[0] ?? base;
}
