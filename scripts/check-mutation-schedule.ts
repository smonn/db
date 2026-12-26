import { execFileSync } from "node:child_process";
import { array, field, number, parseJson, record, string } from "./github-json.ts";

function shouldSkip(env: NodeJS.ProcessEnv): boolean {
  const { GITHUB_EVENT_NAME: event, GITHUB_RUN_ID: runId, GITHUB_SHA: sha } = env;
  if (event !== "schedule") return false;

  const path =
    "repos/{owner}/{repo}/actions/workflows/mutation.yml/runs?branch=main&status=completed&per_page=2";
  const stdout = execFileSync("gh", ["api", path], { encoding: "utf8" });
  const page = record(parseJson(stdout, `gh api ${path}`), "$");
  const runs = field(
    page,
    "workflow_runs",
    array((value, at) => {
      const run = record(value, at);
      return {
        id: field(run, "id", number, at),
        sha: field(run, "head_sha", string, at),
        conclusion: field(run, "conclusion", string, at),
      };
    }),
    "$",
  );
  const previous = runs.find((run) => String(run.id) !== runId);
  return previous?.conclusion === "success" && previous.sha === sha;
}

export function main(env: NodeJS.ProcessEnv = process.env): void {
  try {
    console.log(`skip=${shouldSkip(env)}`);
  } catch (error) {
    console.error("Could not read Mutation run history. Running mutation tests.", error);
    console.log("skip=false");
  }
}

if (import.meta.main) main();
