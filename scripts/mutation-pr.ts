/**
 * Runs Stryker on the lines a pull request changes, writes the survivors and the run time to the
 * job summary, and fails when a mutant survives (#626). To stay fast it doesn't rerun every related
 * test for a static mutant, one that runs while a module loads, so it can't judge one that its
 * covering tests leave alive. The summary counts those; the weekly Mutation run (`mutation.yml`)
 * judges them, and finds stale disables, which a run on part of a file can't tell from untested ones.
 * Stryker mutates only code that lies wholly on changed lines.
 *
 * Run as `pnpm mutation:pr` after `pnpm mutation:mark`, in the checkout of a pull request's merge
 * commit: it diffs `PR_DIFF_BASE` (default `HEAD^1`, the base) against `HEAD`. It writes to the file
 * `GITHUB_STEP_SUMMARY` names, or to stdout when that is unset. Stryker writes no report when no
 * test imports a changed file, and with `allowEmpty` exits 0. That passes only when its log says the
 * changed lines hold no mutants, as in a re-export file (#908).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { array, field, parseJson, record } from "./github-json.ts";
import { mutatedFiles } from "./mark-stryker-disables.ts";
import { mutateGlobs } from "./mutation-shards.ts";
import { findings, REPORT, survivorRow, type Survivor } from "./mutation-report.ts";
import { markDisables, markedDisables } from "./stryker-directive.ts";

const MAX_ROWS = 100;
// Node's default of 1 MB would fail a large PR.
const MAX_DIFF_BYTES = 256 * 1024 * 1024;
// Quoted, a path with a non-ASCII character would match no file.
const DIFF = ["-c", "core.quotepath=off", "diff", "--unified=0", "--no-color"];
const LOG = "stryker.log";
const NO_MUTANTS = /Instrumented \d+ source file\(s\) with 0 mutant\(s\)/u;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u;
const NEW_FILE = /^\+\+\+ b\/(.+)/mu;

/** The changed files that Stryker mutates, sorted. */
export const mutableChanges = (changed: string[], mutable: string[]): string[] => {
  const set = new Set(mutable);
  return changed.filter((file) => set.has(file)).toSorted();
};

/** The lines a hunk adds or changes, plus the line below a disable it removes, which that excused. */
function hunkLines(hunk: string): number[] {
  const match = HUNK.exec(hunk);
  if (match === null) return [];
  const [, first, length = "1"] = match;
  const start = Number(first);
  const count = Number(length);
  const lines = Array.from({ length: count }, (_, offset) => start + offset);
  const removed = hunk.split("\n").filter((line) => line.startsWith("-"));
  const code = removed.map((line) => line.slice(1)).slice(-1);
  // A hunk that adds nothing names the line above it.
  const below = code.some((line) => markDisables(line) !== line)
    ? [start + Math.max(count, 1)]
    : [];
  return [...lines, ...below];
}

/** The lines to mutate that each file gains or changes, from a zero-context unified diff. */
export function changedLines(diff: string): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  for (const section of diff.split(/^diff /mu)) {
    const file = NEW_FILE.exec(section)?.[1];
    if (file === undefined) continue;
    // The part before the first hunk matches no hunk header.
    const hunks = section.split(/^(?=@@ )/mu);
    result.set(file, new Set(hunks.flatMap((hunk) => hunkLines(hunk))));
  }
  return result;
}

/**
 * The changed lines of `source`, plus the line below each changed disable, whose survivor count
 * that line decides.
 */
export function linesToMutate(changed: Set<number>, source: string): number[] {
  const below = markedDisables(source).flatMap(({ line }) => (changed.has(line) ? [line + 1] : []));
  return [...new Set([...changed, ...below])].toSorted((a, b) => a - b);
}

/** Stryker's `file:first-last` patterns for sorted `lines`, one for each unbroken run of them. */
export function mutateRanges(file: string, lines: number[]): string[] {
  const starts = lines.filter((line, i) => lines[i - 1] !== line - 1);
  const ends = lines.filter((line, i) => lines[i + 1] !== line + 1);
  return starts.map((start, i) => `${file}:${start}-${ends[i]}`);
}

const isKilled = ({ status }: Record<string, unknown>): boolean =>
  status === "Killed" || status === "Timeout";

/** A Stryker JSON report without the static mutants it can't judge, and how many those are. */
export function setStaticAside(report: unknown): { judged: unknown; skipped: number } {
  const files: Record<string, unknown> = {};
  let skipped = 0;
  for (const [file, entry] of Object.entries(field(record(report, "$"), "files", record, "$"))) {
    const path = `$.files[${JSON.stringify(file)}]`;
    const fileReport = record(entry, path);
    const all = field(fileReport, "mutants", array(record), path);
    const mutants = all.filter((mutant) => mutant["static"] !== true || isKilled(mutant));
    skipped += all.length - mutants.length;
    files[file] = { ...fileReport, mutants };
  }
  return { judged: { files }, skipped };
}

export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function survivorTable(heading: string, list: Survivor[]): string[] {
  const rows = list.slice(0, MAX_ROWS).map((survivor) => survivorRow(survivor));
  const hidden = list.length - rows.length;
  return [
    "",
    `### ${heading} (${list.length})`,
    "",
    "| File | Line | Mutator | Status |",
    "| --- | --- | --- | --- |",
    ...rows,
    ...(hidden > 0 ? ["", `${hidden} more not shown.`] : []),
  ];
}

export function header(files: string[]): string {
  const noun = files.length === 1 ? "file" : "files";
  const list = files.map((file) => `\`${file}\``).join(", ");
  return `## Mutation on changed lines\n\nMutated the changed lines of ${files.length} ${noun}: ${list}\n`;
}

export type SummaryInput = { survivors: Survivor[]; skipped: number; ms: number };

export function summary({ survivors, skipped, ms }: SummaryInput): string {
  const outcome =
    survivors.length === 0
      ? ["", "No mutant survives."]
      : [
          ...survivorTable("Survivors on lines this PR changed", survivors),
          "",
          "Add a test that fails on each mutant. See AGENTS.md for one that no test can tell apart.",
        ];
  const note =
    skipped === 0
      ? []
      : [
          "",
          `Static mutants left to the weekly run, which reruns every related test for each: ${skipped}`,
        ];
  return [...outcome, ...note, "", `Run time: ${formatDuration(ms)}`, ""].join("\n");
}

export type Deps = {
  git: (args: string[]) => string;
  mutable: () => string[];
  source: (file: string) => string;
  stryker: (ranges: string[]) => void;
  /** The parsed Stryker report, or `undefined` when the run wrote none because it ran no tests. */
  report: () => unknown;
  log: () => string;
  now: () => number;
  write: (text: string) => void;
};

export function realDeps(env: NodeJS.ProcessEnv = process.env): Deps {
  const { GITHUB_STEP_SUMMARY: summaryPath } = env;
  return {
    git: (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: MAX_DIFF_BYTES }),
    mutable: () => mutatedFiles(mutateGlobs({}), process.cwd()),
    source: (file) => readFileSync(file, "utf8"),
    stryker: (ranges) => {
      // A report or log an earlier run left behind would pass for this run's.
      for (const file of [REPORT, LOG]) rmSync(file, { force: true });
      execFileSync(
        "node_modules/.bin/stryker",
        [
          "run",
          "--allowEmpty",
          "--ignoreStatic",
          "--fileLogLevel",
          "info",
          "--mutate",
          ranges.join(","),
        ],
        { stdio: "inherit" },
      );
    },
    report: () =>
      existsSync(REPORT) ? parseJson(readFileSync(REPORT, "utf8"), REPORT) : undefined,
    log: () => readFileSync(LOG, "utf8"),
    now: () => Date.now(),
    write: (text) => {
      if (summaryPath === undefined || summaryPath === "") process.stdout.write(text);
      else appendFileSync(summaryPath, text);
    },
  };
}

/** Each mutable file the PR changed, with the ranges to mutate in it; a file that only lost lines has none. */
function targetsOf(deps: Deps, base: string): { file: string; ranges: string[] }[] {
  const changed = changedLines(deps.git([...DIFF, base, "HEAD"]));
  return mutableChanges([...changed.keys()], deps.mutable())
    .map((file) => {
      const lines = linesToMutate(changed.get(file) ?? new Set(), deps.source(file));
      return { file, ranges: mutateRanges(file, lines) };
    })
    .filter(({ ranges }) => ranges.length > 0);
}

/** Without a report no test ran, which is fine only when there was nothing to test. */
function concludeEmpty(deps: Deps, ms: number): void {
  if (NO_MUTANTS.test(deps.log())) {
    deps.write(`\nSkipped: the changed lines hold no mutants. Run time: ${formatDuration(ms)}\n`);
    return;
  }
  deps.write("\nNo test imports the changed files, so no mutant was tested. Add a test.\n");
  process.exitCode = 1;
}

/** Writes the summary of a finished run, and fails it on a survivor. */
function conclude(deps: Deps, ms: number): void {
  const report = deps.report();
  if (report === undefined) {
    concludeEmpty(deps, ms);
    return;
  }
  const { judged, skipped } = setStaticAside(report);
  const { survivors } = findings(judged);
  deps.write(summary({ survivors, skipped, ms }));
  if (survivors.length > 0) process.exitCode = 1;
}

export function main(env: NodeJS.ProcessEnv = process.env, deps: Deps = realDeps(env)): void {
  const { PR_DIFF_BASE: base = "HEAD^1" } = env;
  const targets = targetsOf(deps, base);
  if (targets.length === 0) {
    deps.write("No mutable lines changed.\n");
    return;
  }
  // Written first, so a run the job timeout kills still names what it was mutating.
  deps.write(header(targets.map(({ file }) => file)));
  const start = deps.now();
  try {
    deps.stryker(targets.flatMap(({ ranges }) => ranges));
  } catch (error) {
    deps.write(`\nStryker failed after ${formatDuration(deps.now() - start)}.\n`);
    throw error;
  }
  conclude(deps, deps.now() - start);
}

if (import.meta.main) main();
