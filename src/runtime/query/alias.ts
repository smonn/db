import { nameWithSuffix } from "../internal/index.ts";

/**
 * A joined table's alias: its SQL name, or on a repeat the first of `_2`, `_3`, and so on that no
 * earlier table uses, with the name cut to fit Postgres's limit.
 */
export function aliasFor(name: string, used: ReadonlySet<string>): string {
  let alias = name;
  for (let n = 2; used.has(alias); n += 1) {
    const suffix = `_${n}`;
    alias = nameWithSuffix(name, suffix);
  }
  return alias;
}
