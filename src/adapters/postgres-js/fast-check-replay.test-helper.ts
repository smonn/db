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
