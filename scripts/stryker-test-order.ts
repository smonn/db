/**
 * Orders the test files of a Stryker run fastest first, for `vitest.config.ts`. Stryker stops a
 * mutant's run at its first failing test, and Vitest's own order starts with the slowest file, so a
 * mutant that any test would kill sat through the slow ones first (#626).
 */

type Timing = { readonly failed: boolean; readonly duration: number };

export type Entry<T> = { readonly file: T; readonly group: number; readonly timing?: Timing };

/**
 * By group, then the files whose last run failed, since neighbouring mutants tend to share a
 * killer, then the shortest. A file not run yet counts as the shortest.
 */
export function fastestFirst<T>(entries: readonly Entry<T>[]): T[] {
  const passed = ({ timing }: Entry<T>): number => Number(timing?.failed !== true);
  const duration = ({ timing }: Entry<T>): number => timing?.duration ?? 0;
  return entries
    .toSorted((a, b) => a.group - b.group || passed(a) - passed(b) || duration(a) - duration(b))
    .map(({ file }) => file);
}
