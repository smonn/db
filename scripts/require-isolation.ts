/**
 * Refuses a test project that runs without isolation, by `--no-isolate` or its own config. One test
 * file's modules then stay loaded for the next, so a `vi.mock` can miss them and a script test can
 * run the real `gh`. `vitest.config.ts` calls it from `configureVitest`, which Vitest runs for each
 * project that extends the root config; it drops `globalSetup` from those projects.
 */
export function requireIsolation(project: { config: { isolate: boolean } }): void {
  if (project.config.isolate) return;
  throw new Error(
    "Run the tests with isolation on: without it, mocks miss modules that earlier files loaded, and script tests can reach the real gh",
  );
}
