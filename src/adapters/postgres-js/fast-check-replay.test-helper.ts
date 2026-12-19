import { randomInt } from "node:crypto";

type Env = Readonly<Record<string, string | undefined>>;

const set = (value: string | undefined): value is string => value !== undefined && value !== "";

function parseSeed(seed: string): number {
  const parsed = Number(seed);
  if (!Number.isInteger(parsed)) {
    throw new TypeError(`FC_SEED must be an integer, got ${JSON.stringify(seed)}`);
  }
  return parsed;
}

/**
 * `params` for `fc.assert`, with the run a failure printed replayed when `FC_SEED` and `FC_PATH`
 * hold its `seed` and `path`. Unset, `params` come back as they are, so the run draws a fresh seed.
 * A seed that is not an integer, or a path without a seed, throws instead of drawing a fresh seed.
 */
export function fastCheckReplay<T extends object>(
  params: T,
  env: Env = process.env,
): T & { readonly seed?: number; readonly path?: string } {
  const { FC_SEED: seed, FC_PATH: path } = env;
  if (!set(seed)) {
    if (set(path)) throw new Error("FC_PATH needs FC_SEED: set both to replay a run");
    return params;
  }
  return { ...params, seed: parseSeed(seed), ...(set(path) ? { path } : {}) };
}

export type FastCheckRun = { readonly seed: number; readonly numRuns: number };

function parseRuns(runs: string): number {
  const parsed = Number(runs);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new TypeError(`FC_RUNS must be a positive integer, got ${JSON.stringify(runs)}`);
  }
  return parsed;
}

/**
 * The runs of a property: `numRuns` from each of `seeds`, so a pull request's run repeats. With
 * `FC_RUNS` set, as a scheduled job sets it, one run of that many from a fresh seed instead. With
 * `FC_SEED` set, one run from it, so a replay through `fastCheckReplay` runs once.
 */
export function fastCheckRuns(
  seeds: readonly number[],
  numRuns: number,
  env: Env = process.env,
  fresh: () => number = () => randomInt(2 ** 31),
): FastCheckRun[] {
  const { FC_RUNS: runs, FC_SEED: seed } = env;
  if (set(seed)) return [{ seed: parseSeed(seed), numRuns: set(runs) ? parseRuns(runs) : numRuns }];
  if (!set(runs)) return seeds.map((each) => ({ seed: each, numRuns }));
  return [{ seed: fresh(), numRuns: parseRuns(runs) }];
}
