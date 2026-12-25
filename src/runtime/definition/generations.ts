import type { Columns } from "./column.ts";
import { expressionOf, readingInto, rememberExpression } from "./index-expressions.ts";
import type { RuntimeRefs } from "./table-keys.ts";

/** A generated column's expression as DDL text, each column quoted and named by its key. */
export type Generation = {
  readonly expression: string;
  /** The keys of the columns the expression names, in the order it names them. */
  readonly reads: readonly string[];
};

const ENTRY = "generated";

/**
 * The expression the second callback's `generated` gives each column `.generatedAs()` marked,
 * keyed by column. Every marked column needs one, and no other column takes one (ADR-0034).
 */
export function generationsOf(
  columns: Columns,
  own: RuntimeRefs,
  declared: unknown,
): Readonly<Record<string, Generation>> {
  const given = entriesOf(declared);
  refuseUnexpected(columns, given);
  const generations: Record<string, Generation> = {};
  for (const [key, { state }] of Object.entries(columns)) {
    if (state.generation === undefined) continue;
    if (!Object.hasOwn(given, key)) {
      throw new Error(
        `Column "${key}" calls generatedAs() but the table's second callback gives it no expression under generated`,
      );
    }
    const reads: string[] = [];
    const expression = expressionOf(own, given[key], ENTRY, readingInto(reads));
    if (expression === undefined) {
      throw new TypeError(`The table's generated takes an sql expression for "${key}"`);
    }
    const generation = { expression, reads };
    rememberExpression(generation, own, given[key], ENTRY);
    generations[key] = generation;
  }
  return generations;
}

function refuseUnexpected(columns: Columns, given: Readonly<Record<string, unknown>>): void {
  const byKey = new Map(Object.entries(columns));
  for (const key of Object.keys(given)) {
    const column = byKey.get(key);
    if (column === undefined) {
      throw new Error(
        `The table's generated gives an expression for "${key}", which is not a column`,
      );
    }
    if (column.state.generation === undefined) {
      throw new Error(
        `The table's generated gives an expression for "${key}", which doesn't call generatedAs()`,
      );
    }
  }
}

function entriesOf(declared: unknown): Readonly<Record<string, unknown>> {
  if (declared === undefined) return {};
  if (typeof declared !== "object" || declared === null || Array.isArray(declared)) {
    throw new TypeError(
      "The table's generated takes an object of sql expressions, keyed by column",
    );
  }
  return { ...declared };
}
