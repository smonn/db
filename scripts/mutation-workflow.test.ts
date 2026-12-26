import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const workflow = readFileSync(".github/workflows/mutation.yml", "utf8");
const job = (id: string): string =>
  workflow.split(`\n  ${id}:\n`)[1]?.split(/\n {2}\w+:\n/u)[0] ?? "";

test("the history check exposes the script's skip decision to the workflow", () => {
  const preflight = job("preflight");
  expect(preflight).toContain("actions: read");
  expect(preflight).toContain("skip: ${{ steps.history.outputs.skip }}");
  expect(preflight).toContain("id: history");
  expect(preflight).toContain('run: node scripts/check-mutation-schedule.ts >> "$GITHUB_OUTPUT"');
});

test("the matrix skips only on an explicit skip and Report requires successful shards", () => {
  const shards = job("mutation");
  expect(shards).toContain("needs: [preflight]");
  expect(shards).toContain("if: ${{ !cancelled() && needs.preflight.outputs.skip != 'true' }}");
  const report = job("report");
  expect(report).toContain("needs: [mutation]");
  expect(report).not.toMatch(/^ {4}if:/mu);
});

test("Failure still reports a non-successful shard or report unless the workflow cancelled or skipped by decision", () => {
  const failure = job("failure");
  expect(failure).toContain("needs: [preflight, mutation, report]");
  expect(failure).toContain(`if: >-
      \${{ always() && !cancelled() && needs.preflight.outputs.skip != 'true' &&
          (needs.mutation.result != 'success' || needs.report.result != 'success') }}`);
});
