import { writeCurrent, writeMigration } from "../../runtime/internal/index.ts";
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
import type { ColumnSpec, Spec } from "./convergence-specs.test-helper.ts";
import type { GenerateResult } from "./generate.ts";
import {
  filesIn,
  memoryFileSystem,
  type MemoryFileSystem,
} from "./memory-file-system.test-helper.ts";
import { reset } from "./reset.ts";

/** The Postgres code of the failure under `error`. A failed Dev catch-up wraps it twice more. */
function codeOf(error: unknown): unknown {
  if (!(error instanceof Error)) return undefined;
  const { cause } = error;
  if (typeof cause === "object" && cause !== null && "code" in cause) return cause.code;
  return codeOf(cause);
}

const labelsOf = (spec: Spec, type: string): readonly string[] =>
  spec.enums.find((entry) => entry.name === type)?.labels ?? [];

/** Whether an enum swaps: `after` removes or reorders one of the labels `before` (ADR-0023). */
function swaps(before: readonly string[], after: readonly string[]): boolean {
  let next = 0;
  for (const label of before) {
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
 * Whether generate writes `USING` for every retype `cast` can name (ADR-0023): to an enum from text
 * or an enum, between arrays of them, or across an enum swap. Postgres names the column and the new
 * type, not the table, so a second table's column of that name and type makes the failure ambiguous.
 */
function alwaysUsing(from: Spec, to: Spec, cast: Cast): boolean {
  const retypes = to.tables.flatMap((table) => {
    const after = table.columns.find((spec) => spec.name === cast.column);
    if (after === undefined || spelling(after) !== cast.type) return [];
    const before = from.tables
      .find((other) => other.name === (table.renamedFrom ?? table.name))
      ?.columns.find((spec) => spec.name === (after.renamedFrom ?? after.name));
    return before === undefined ? [] : [{ before, after }];
  });
  // A column that keeps its type gets no statement, so it can't be the one that failed.
  const changed = retypes.filter(
    ({ before, after }) => usesUsing(before, after, from, to) || !keepsType(before, after, to),
  );
  return (
    changed.length > 0 && changed.every((each) => usesUsing(each.before, each.after, from, to))
  );
}

function keepsType(before: ColumnSpec, after: ColumnSpec, to: Spec): boolean {
  const renamed = [...to.enums, ...to.domains].find((spec) => spec.name === after.type);
  return before.array === after.array && before.type === (renamed?.renamedFrom ?? after.type);
}

function usesUsing(before: ColumnSpec, after: ColumnSpec, from: Spec, to: Spec): boolean {
  const target = to.enums.find((spec) => spec.name === after.type);
  if (target === undefined || before.array !== after.array) return false;
  const was = target.renamedFrom ?? target.name;
  if (before.type === was) return swaps(labelsOf(from, was), target.labels);
  return before.type === "text" || from.enums.some((spec) => spec.name === before.type);
}

/**
 * Whether generate refused the pair in a way the ADRs document, so the pair passes:
 * - `55P04`: a label added and used in one migration (ADR-0023).
 * - `42804`: a retype with no implicit cast, which needs a hand edit (diff-engine.md's SQL rules),
 *   unless generate writes `USING` for every retype it can name.
 */
export function documentedRefusal(error: unknown, from: Spec, to: Spec): boolean {
  const code = codeOf(error);
  if (code === "55P04") return true;
  if (code !== "42804") return false;
  const cast = castOf(error instanceof Error ? error.message : "");
  return cast !== undefined && !alwaysUsing(from, to, cast);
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

const MIGRATIONS = "db/migrations";

type Held = {
  readonly fileSystem: MemoryFileSystem;
  readonly migrations: string;
  /** The body of the uncommitted `current.sql` the Dev database has run, if any. */
  readonly current: string | undefined;
};

/**
 * Puts `definition` in the files, as a Committed migration, or, when `uncommitted`, as a
 * `current.sql` that `dev` has run: the state a generate run leaves, without the cost of its Shadow
 * and Definition databases. An empty Definition writes no `current.sql`, so it is Committed.
 */
export async function filesHolding(
  dev: Driver,
  definition: DefinitionTables,
  uncommitted: boolean,
): Promise<Held> {
  const built = await buildSql(dev, definition);
  if (!uncommitted || built === "") {
    const committed = await writeMigration("000001-from.sql", undefined, built);
    const fileSystem = memoryFileSystem(filesIn(MIGRATIONS, [committed]));
    return { fileSystem, migrations: MIGRATIONS, current: undefined };
  }
  const { body, content } = await writeCurrent(built);
  const fileSystem = memoryFileSystem({ [`${MIGRATIONS}/current.sql`]: content });
  await reset({ driver: dev, fileSystem, migrations: MIGRATIONS });
  return { fileSystem, migrations: MIGRATIONS, current: body };
}

/**
 * What generating does to the Dev database: an empty one is reset from the files, and one that
 * holds `current` is diffed, unless the new `sql` is the same.
 */
export function outcomeOf(
  current: string | undefined,
  sql: string | undefined,
): GenerateResult["devDatabase"]["kind"] {
  if (current === undefined) return "reset";
  return sql === current ? "none" : "diffed";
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
