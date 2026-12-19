import type { Driver } from "../../runtime/ports/index.ts";
import {
  arePayloadsEqual,
  qualified,
  readDefinition,
  type Catalog,
  type DefinitionTables,
} from "../catalog/index.ts";
import { diff } from "../diff/index.ts";
import { introspect } from "../introspect/index.ts";
import { isScalar, type ColumnSpec, type Spec } from "./convergence-specs.test-helper.ts";

function codeOf(error: unknown): unknown {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
}

const usingFrom = (spec: ColumnSpec): boolean => spec.type === "text" || !isScalar(spec.type);

const labelsOf = (spec: Spec, type: string): readonly string[] =>
  spec.enums.find((entry) => entry.name === type)?.labels ?? [];

/** Whether the enum `type` swaps: `to` removes or reorders one of its labels (ADR-0023). */
function swaps(type: string, from: Spec, to: Spec): boolean {
  const after = labelsOf(to, type);
  let next = 0;
  for (const label of labelsOf(from, type)) {
    next = after.indexOf(label, next);
    if (next === -1) return true;
  }
  return false;
}

type Cast = { readonly column: string; readonly type: string };

function castOf(message: string): Cast | undefined {
  const match = /column "(\w+)" cannot be cast automatically to type (\S+)/u.exec(message);
  return match === null
    ? undefined
    : { column: match[1]!, type: match[2]!.replace(/^public\./u, "") };
}

const spelling = (spec: ColumnSpec): string => `${spec.type}${spec.array ? "[]" : ""}`;

/**
 * Whether generate writes `USING` for the retype `cast` names (ADR-0023): to an enum from text or
 * an enum, between arrays of them, or across an enum swap. Postgres names the column and the new
 * type, not the table.
 */
function retypesWithUsing(from: Spec, to: Spec, cast: Cast): boolean {
  return from.tables.some((table) => {
    const before = table.columns.find((spec) => spec.name === cast.column);
    const after = to.tables
      .find((other) => other.name === table.name)
      ?.columns.find((spec) => spec.name === cast.column);
    if (before === undefined || after === undefined || spelling(after) !== cast.type) return false;
    return usesUsing(before, after, from, to);
  });
}

function usesUsing(before: ColumnSpec, after: ColumnSpec, from: Spec, to: Spec): boolean {
  if (before.array !== after.array || !usingFrom(before) || isScalar(after.type)) return false;
  return before.type !== after.type || swaps(after.type, from, to);
}

/**
 * Whether generate refused the pair in a way the ADRs document, so the pair passes:
 * - `55P04`: a label added and used in one migration (ADR-0023).
 * - `42804`: a retype with no implicit cast, which needs a hand edit (diff-engine.md's SQL rules),
 *   unless generate writes `USING` for it.
 */
export function documentedRefusal(error: unknown, from: Spec, to: Spec): boolean {
  const code = codeOf(error);
  if (code === "55P04") return true;
  if (code !== "42804") return false;
  const cast = castOf(error instanceof Error ? error.message : "");
  return cast !== undefined && !retypesWithUsing(from, to, cast);
}

/**
 * The SQL that builds `definition` into `database`, which holds only `public`, as generate builds
 * the Definition database.
 */
export async function buildSql(database: Driver, definition: DefinitionTables): Promise<string> {
  const wanted = readDefinition(definition).catalog;
  const existing = [...(await introspect(database))].filter(([key]) => wanted.has(key));
  return diff(new Map(existing), wanted).sql;
}

/** Each fact that differs between the two catalogs, one line each. */
function differences(actual: Catalog, wanted: Catalog): string[] {
  const lines: string[] = [];
  for (const [key, fact] of actual) {
    const other = wanted.get(key);
    if (other === undefined) lines.push(`${fact.kind} ${qualified(fact, actual)} is extra`);
    else if (!arePayloadsEqual(fact.payload, other.payload)) {
      lines.push(
        `${fact.kind} ${qualified(fact, actual)} is ${JSON.stringify(fact.payload)}, wanted ${JSON.stringify(other.payload)}`,
      );
    }
  }
  for (const [key, fact] of wanted) {
    if (!actual.has(key)) lines.push(`${fact.kind} ${qualified(fact, wanted)} is missing`);
  }
  return lines;
}

/** Each fact that differs between the two databases, one line each. */
export async function leftover(actual: Driver, wanted: Driver): Promise<string[]> {
  return differences(await introspect(actual), await introspect(wanted));
}
