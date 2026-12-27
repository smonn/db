/**
 * Vitest global setup that refuses `--no-isolate`. Without isolation, one test file's modules stay
 * loaded for the next, so a `vi.mock` can miss them and a script test can run the real `gh`.
 */
export default function requireIsolation(project: { config: { isolate: boolean } }): void {
  if (project.config.isolate) return;
  throw new Error(
    "Run the tests with isolation on: without it, mocks miss modules that earlier files loaded, and script tests can reach the real gh",
  );
}
