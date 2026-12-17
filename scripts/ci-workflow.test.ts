import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const metadata = readFileSync(".github/workflows/pr.yml", "utf8");

const jobNames = (workflow: string): string[] =>
  Array.from(workflow.matchAll(/^ {4}name: (.+)$/gmu), (match) => String(match[1]));

const types = (workflow: string): string => String(/^ {4}types: (.+)$/mu.exec(workflow)?.[1]);

test("ci.yml does not run on a PR edit, so a title or body edit can't restart the code checks", () => {
  expect(types(ci)).not.toContain("edited");
});

test("the metadata workflow runs on a PR edit", () => {
  expect(types(metadata)).toContain("edited");
});

test("no job name holds an expression, since GitHub doesn't evaluate one in a skipped job", () => {
  expect([...jobNames(ci), ...jobNames(metadata)].filter((name) => name.includes("${{"))).toEqual(
    [],
  );
});

test("the code workflow keeps its job names, and the metadata workflow names its one job Metadata", () => {
  expect(jobNames(ci)).toEqual(
    expect.arrayContaining([
      "Docs",
      "Mermaid",
      "Typecheck",
      "Lint",
      "Test",
      "Test (Postgres 19)",
      "Test (Node 24)",
      "Required",
    ]),
  );
  expect(jobNames(metadata)).toEqual(["Metadata"]);
});

test("the Required job waits on the Node 24 tests, which pin the README's oldest Node major", () => {
  expect(/needs: \[[^\]]*test-node-24[^\]]*\]/u.test(ci)).toBe(true);
  expect(ci).toContain('node-version: "24.');
});

test("the Required job waits on the Postgres 19 tests, and the Test job stays on 18", () => {
  expect(/needs: \[[^\]]*test-postgres-19[^\]]*\]/u.test(ci)).toBe(true);
  expect(/^ {2}test:\n(?: {4}.*\n)*? {8}image: postgres:18@/mu.test(ci)).toBe(true);
  expect(/^ {2}test-postgres-19:\n(?: {4}.*\n)*? {8}image: postgres:19@/mu.test(ci)).toBe(true);
});

test("the Required job waits on the mutation dry run", () => {
  expect(/needs: \[[^\]]*mutation-dry-run[^\]]*\]/u.test(ci)).toBe(true);
  expect(ci).toContain("run: pnpm mutation:dry");
});

test("the PR title check lives only in the metadata workflow", () => {
  expect(ci).not.toContain("check:pr");
  expect(metadata).toContain("run: pnpm check:pr");
});

test("a new push cancels a pull request's older run, but a merge to main never cancels another's", () => {
  expect(ci).toContain(`
concurrency:
  group: \${{ github.workflow }}-\${{ github.event_name == 'push' && github.sha || github.ref }}
  cancel-in-progress: true
`);
});
