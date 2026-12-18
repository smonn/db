type Env = Readonly<Record<string, string | undefined>>;

/**
 * `params` for `fc.assert`, with the run a failure printed replayed when `FC_SEED` and `FC_PATH`
 * hold its `seed` and `path`. Unset, `params` come back as they are, so the run draws a fresh seed.
 */
export function fastCheckReplay<T extends object>(
  params: T,
  env: Env = process.env,
): T & { readonly seed?: number; readonly path?: string } {
  const { FC_SEED: seed, FC_PATH: path } = env;
  if (seed === undefined || seed === "") return params;
  return { ...params, seed: Number(seed), ...(path === undefined || path === "" ? {} : { path }) };
}
