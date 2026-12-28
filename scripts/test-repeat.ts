import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { array, field, literal, parseJson, record, string } from "./github-json.ts";

const assertionStatus = literal("passed", "failed", "pending", "skipped", "todo");

type Assertion = { fullName: string; status: ReturnType<typeof assertionStatus> };
type Counts = Map<string, { label: string; passed: number; failed: number }>;

function readAssertion(value: unknown, path: string): Assertion {
  const entry = record(value, path);
  return {
    fullName: field(entry, "fullName", string, path),
    status: field(entry, "status", assertionStatus, path),
  };
}

function readAssertions(file: string, run: number, report: string): Assertion[] {
  const summary = record(parseJson(readFileSync(report).toString(), report), report);
  const testResults = field(summary, "testResults", array(record), report);
  const [result] = testResults;
  if (result?.["name"] !== file || testResults.length !== 1) {
    throw new Error(`Expected only ${file} in the Vitest report for run ${run}.`);
  }
  return field(result, "assertionResults", array(readAssertion), report);
}

function runOnce(file: string, run: number, report: string, args: string[]) {
  const child = spawnSync("pnpm", [...args, "--outputFile", report], { stdio: "inherit" });
  if (child.error) throw child.error;
  if (child.status !== 0 && child.status !== 1) {
    throw new Error(`Vitest stopped in run ${run} (${child.signal ?? child.status}).`);
  }
  return { failed: child.status === 1, assertions: readAssertions(file, run, report) };
}

function tally(counts: Counts, assertions: Assertion[]): void {
  const occurrences = new Map<string, number>();
  for (const { fullName, status } of assertions) {
    const occurrence = (occurrences.get(fullName) ?? 0) + 1;
    occurrences.set(fullName, occurrence);
    const key = JSON.stringify([fullName, occurrence]);
    const label = occurrence === 1 ? fullName : `${fullName} [${occurrence}]`;
    const count = counts.get(key) ?? { label, passed: 0, failed: 0 };
    count.passed += Number(status === "passed");
    count.failed += Number(status === "failed");
    counts.set(key, count);
  }
}

function repeat(file: string, runs: number, coverage: boolean, directory: string): number {
  const args = ["exec", "vitest", "run", file, "--reporter=dot", "--reporter=json"];
  if (coverage) {
    args.push(
      "--coverage",
      "--coverage.reporter=json-summary",
      `--coverage.reportsDirectory=${join(directory, "coverage")}`,
      "--coverage.thresholds.lines=0",
      "--coverage.thresholds.statements=0",
      "--coverage.thresholds.functions=0",
      "--coverage.thresholds.branches=0",
    );
  }
  const counts: Counts = new Map();
  let failed = 0;
  for (let run = 1; run <= runs; run++) {
    const report = join(directory, `run-${run}.json`);
    const result = runOnce(file, run, report, args);
    failed += Number(result.failed);
    tally(counts, result.assertions);
    console.log(`Runs after ${run} of ${runs}: ${run - failed} passed, ${failed} failed`);
  }
  for (const count of counts.values()) {
    console.log(`${count.label}: ${count.passed} passed, ${count.failed} failed`);
  }
  return failed > 0 ? 1 : 0;
}

function resolveFile(path: string): string {
  const file = realpathSync(path);
  if (!statSync(file).isFile()) throw new Error(`Expected a test file at ${path}.`);
  return file;
}

function readOptions(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { coverage: { type: "boolean", default: false } },
  });
  const [file, count, ...extra] = positionals;
  const runs = Number(count);
  if (
    file === undefined ||
    file.length === 0 ||
    extra.length > 0 ||
    !Number.isSafeInteger(runs) ||
    runs < 1
  ) {
    throw new Error(
      "Usage: node scripts/test-repeat.ts <test-file> <positive-run-count> [--coverage]",
    );
  }
  return { file, runs, coverage: values.coverage };
}

export function main(args: string[] = process.argv.slice(2)): void {
  try {
    const { file, runs, coverage } = readOptions(args);
    const target = resolveFile(file);
    const directory = mkdtempSync(join(tmpdir(), "db-test-repeat-"));
    try {
      process.exitCode = repeat(target, runs, coverage, directory);
    } finally {
      rmSync(directory, { recursive: true });
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 2;
  }
}

if (import.meta.main) main();
