import { quoteIdentifier } from "../internal/index.ts";
import { inlineSql, type RenderedSql } from "../sql/index.ts";
import { columnOf, type RuntimeRefs } from "./table-keys.ts";

/** An index key, a predicate, or a generation expression written with the `sql` template, naming columns through the table's references. */
export type SqlExpression = { toSql(): RenderedSql };

type Rename = (key: string) => string;

/**
 * The expression as DDL text, each reference as its quoted column, named by `rename` (its key by
 * default), or `undefined` when `given` is no `sql` expression. DDL binds nothing, so any other
 * interpolated value throws.
 */
export function expressionOf(
  own: RuntimeRefs,
  given: unknown,
  entry: string,
  rename: Rename = (key) => key,
): string | undefined {
  const text = inlineSql(given, (value) => {
    if (typeof value !== "object" || value === null || !("~ref" in value)) {
      throw new TypeError(
        `The table's ${entry} takes column references in an sql expression, not values; write a literal in the SQL text`,
      );
    }
    return quoteIdentifier(rename(columnOf(own, value, entry)));
  });
  if (text?.trim() === "")
    throw new Error(`The table's ${entry} takes an sql expression that is empty`);
  return text?.trim();
}

/** A `rename` for `expressionOf` that keeps each key it names in `reads` and renames none. */
export function readingInto(reads: string[]): Rename {
  return (key) => {
    reads.push(key);
    return key;
  };
}

/** Kept apart from the holder, so its payload holds only the text the catalog compares. */
const renders = new WeakMap<object, (rename: Rename) => string | undefined>();

/**
 * Remembers the expression behind `holder`, an expression key, an index for its `where`, or a
 * generation, since `defineDatabase` maps column keys to SQL names only after `defineTable`
 * rendered it.
 */
export function rememberExpression(
  holder: object,
  own: RuntimeRefs,
  given: unknown,
  entry: string,
): void {
  renders.set(holder, (rename) => expressionOf(own, given, entry, rename));
}

/** The expression behind `holder` with each column named by `rename`; `undefined` when none was remembered. */
export function renamedExpression(holder: object, rename: Rename): string | undefined {
  return renders.get(holder)?.(rename);
}
