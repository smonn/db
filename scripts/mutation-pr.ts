/**
 * Runs Stryker on the lines a pull request changes, writes the survivors and the run time to the
 * job summary, and fails when a mutant survives (#626). To stay fast it leaves out static mutants,
 * the ones that run while a module loads, since each reruns every related test. The summary counts
 * them; the weekly Mutation run (`mutation.yml`) tests them, and finds stale disables, which a run
 * on part of a file can't tell from untested ones.
 *
 * Run as `pnpm mutation:pr` after `pnpm mutation:mark`, in the checkout of a pull request's merge
 * commit: it diffs `PR_DIFF_BASE` (default `HEAD^1`, the base) against `HEAD`. It writes to the file
 * `GITHUB_STEP_SUMMARY` names, or to stdout when that is unset. Changed lines that hold no mutants
 * skip the run: it sets `allowEmpty`, which Stryker needs to exit 0 then, and Stryker writes no
 * report (#908).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { array, field, parseJson, record } from "./github-json.ts";
import { mutatedFiles } from "./mark-stryker-disables.ts";
import { mutateGlobs } from "./mutation-shards.ts";
import { findings, REPORT, survivorRow, type Survivor } from "./mutation-report.ts";
import { markedDisables } from "./stryker-directive.ts";

const MAX_ROWS = 100;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u;
const NEW_FILE = /^\+\+\+ b\/(.+)/u;

/** The changed files that Stryker mutates, sorted. */
export const mutableChanges = (changed: string[], mutable: string[]): string[] => {
  const set = new Set(mutable);
  return changed.filter((file) => set.has(file)).toSorted();
};

function hunkLines(text: string): number[] {
  const hunk = HUNK.exec(text);
  if (hunk === null) return [];
  const start = Number(hunk[1]);
  const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
  return Array.from({ length: count }, (_, offset) => start + offset);
}

/** The lines each file gains or changes, from the hunks of a zero-context unified diff. */
export function changedLines(diff: string): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  // Hunks before the first file header land in a set nobody reads.
  let current = new Set<number>();
  for (const text of diff.split("\n")) {
    const file = NEW_FILE.exec(text)?.[1];
    if (file === undefined) {
      for (const line of hunkLines(text)) current.add(line);
      continue;
    }
    current = new Set();
    result.set(file, current);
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

const STATIC_REASON = "Static mutant";

/** How many mutants of a Stryker JSON report it skipped as static. */
export function staticCount(report: unknown): number {
  const files = field(record(report, "$"), "files", record, "$");
  return Object.entries(files)
    .flatMap(([file, entry]) => {
      const path = `$.files[${JSON.stringify(file)}]`;
      return field(record(entry, path), "mutants", array(record), path);
    })
    .filter(({ statusReason }) => String(statusReason).startsWith(STATIC_REASON)).length;
}

export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function survivorTable(heading: string, list: Survivor[]): string[] {
  if (list.length === 0) return [];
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
          `Static mutants left to the weekly run, since each reruns every related test: ${skipped}`,
        ];
  return [...outcome, ...note, "", `Run time: ${formatDuration(ms)}`, ""].join("\n");
}

export type Deps = {
  git: (args: string[]) => string;
  mutable: () => string[];
  source: (file: string) => string;
  stryker: (ranges: string[]) => void;
  /** The parsed Stryker report, or `undefined` when the run wrote none because it had no mutants. */
  report: () => unknown;
  now: () => number;
  write: (text: string) => void;
};

export function realDeps(env: NodeJS.ProcessEnv = process.env): Deps {
  const { GITHUB_STEP_SUMMARY: summaryPath } = env;
  return {
    git: (args) => execFileSync("git", args, { encoding: "utf8" }),
    mutable: () => mutatedFiles(mutateGlobs({}), process.cwd()),
    source: (file) => readFileSync(file, "utf8"),
    stryker: (ranges) => {
      // A report an earlier run left behind would pass for this run's.
      rmSync(REPORT, { force: true });
      execFileSync(
        "node_modules/.bin/stryker",
        ["run", "--allowEmpty", "--ignoreStatic", "--mutate", ranges.join(",")],
        { stdio: "inherit" },
      );
    },
    report: () =>
      existsSync(REPORT) ? parseJson(readFileSync(REPORT, "utf8"), REPORT) : undefined,
    now: () => Date.now(),
    write: (text) => {
      if (summaryPath === undefined || summaryPath === "") process.stdout.write(text);
      else appendFileSync(summaryPath, text);
    },
  };
}

/** Each mutable file the PR changed, with the ranges to mutate in it; a file that only lost lines has none. */
function targetsOf(deps: Deps, base: string): { file: string; ranges: string[] }[] {
  const changed = changedLines(deps.git(["diff", "--unified=0", "--no-color", base, "HEAD"]));
  return mutableChanges([...changed.keys()], deps.mutable())
    .map((file) => {
      const lines = linesToMutate(changed.get(file) ?? new Set(), deps.source(file));
      return { file, ranges: mutateRanges(file, lines) };
    })
    .filter(({ ranges }) => ranges.length > 0);
}

/** Writes the summary of a finished run, or the skip notice when Stryker wrote no report. */
function conclude(deps: Deps, ms: number): void {
  const report = deps.report();
  if (report === undefined) {
    deps.write(`\nSkipped: the changed lines hold no mutants. Run time: ${formatDuration(ms)}\n`);
    return;
  }
  const { survivors } = findings(report);
  deps.write(summary({ survivors, skipped: staticCount(report), ms }));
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
