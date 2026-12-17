/**
 * Lists each workflow with a `startup_failure` run in the past 8 days, and exits 1 when there is
 * one. A workflow that fails at startup runs no job, so nothing reports it: GitHub blocked
 * `pull_request_target` on public repositories on 2026-12-02, and Clear stale review then failed
 * at startup 19 times before anyone looked (#872). Each line holds the workflow's name, its
 * failure count, and the latest failed run. It exits 1 too when the run list can't be read, so an
 * outage is never mistaken for a clean week. Other failed runs are out of scope.
 *
 * Run with `gh` authenticated, as `pnpm check:startup`; the Startup failures workflow runs it
 * weekly. It reads the live run list, so `pnpm check` leaves it out.
 */
import { spawnSync } from "node:child_process";
import { array, field, nullable, parseJson, record, string, type Reader } from "./github-json.ts";

// One day over the weekly schedule, so a late-starting run still overlaps the last one's window.
const WINDOW_DAYS = 8;

export type Run = { name: string | null; path: string; html_url: string; created_at: string };

const readRun: Reader<Run> = (value, path) => {
  const run = record(value, path);
  return {
    name: field(run, "name", nullable(string), path),
    path: field(run, "path", string, path),
    html_url: field(run, "html_url", string, path),
    created_at: field(run, "created_at", string, path),
  };
};

const readPage: Reader<Run[]> = (value, path) =>
  field(record(value, path), "workflow_runs", array(readRun), path);

/** The start of the window that ends at `now`, as the ISO time GitHub's `created` filter takes. */
export function windowStart(now: Date): string {
  const start = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return `${start.toISOString().slice(0, 19)}Z`;
}

function readRuns(now: Date): Run[] {
  const path = `repos/{owner}/{repo}/actions/runs?status=startup_failure&per_page=100&created=>=${windowStart(now)}`;
  const result = spawnSync("gh", ["api", "--paginate", "--slurp", path], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`gh api ${path} failed:\n${result.stderr.trim()}`);
  return array(readPage)(parseJson(result.stdout, `gh api ${path}`), "$").flat();
}

/** One line for each workflow in `runs`, most failures first: its name, its count, and its latest run. */
export function summarize(runs: Run[]): string[] {
  const byWorkflow = new Map<string, { count: number; latest: Run }>();
  for (const run of runs) {
    const seen = byWorkflow.get(run.path);
    const newer = seen === undefined || run.created_at > seen.latest.created_at;
    const latest = newer ? run : seen.latest;
    byWorkflow.set(run.path, { count: (seen?.count ?? 0) + 1, latest });
  }
  return [...byWorkflow.values()]
    .toSorted((a, b) => b.count - a.count)
    .map(({ count, latest }) => {
      const noun = count === 1 ? "startup failure" : "startup failures";
      return `${latest.name ?? latest.path}: ${count} ${noun}, latest ${latest.html_url}`;
    });
}

export function main(now: Date = new Date()): void {
  try {
    const lines = summarize(readRuns(now));
    if (lines.length === 0) {
      console.log(`No workflow had a startup failure in the past ${WINDOW_DAYS} days.`);
      return;
    }
    console.log(lines.join("\n"));
    process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (import.meta.main) main();
