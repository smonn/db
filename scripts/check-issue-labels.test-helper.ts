import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Mock, onTestFinished, vi } from "vitest";
import { MARKER, main, type LabelledIssue, type LabelsEvent } from "./check-issue-labels.ts";

export type Gh = Mock<(args: string[]) => string>;

export const issueRoute = "repos/smonn/db/issues/7";
export const commentsRoute = "repos/smonn/db/issues/7/comments?per_page=100";

export function labelled(...names: string[]): LabelledIssue["labels"] {
  return names.map((name) => ({ name }));
}

/** An issue as `GET /repos/{repo}/issues/{n}` returns it, trimmed to what the check reads. */
export function fetched(overrides: Partial<LabelledIssue> = {}): LabelledIssue {
  return {
    number: 7,
    state: "open",
    labels: labelled("ready-for-agent", "priority:medium", "enhancement"),
    user: { type: "User" },
    ...overrides,
  };
}

export function event(current: LabelledIssue, action = "labeled", label?: string): LabelsEvent {
  const removed = label === undefined ? {} : { label: { name: label } };
  return { action, ...removed, issue: current, repository: { full_name: "smonn/db" } };
}

/**
 * Answers each call from `routes`, keyed by its last argument; a list route holds its pages. A
 * call whose last argument is in `failures` throws that error, as `gh` does when GitHub refuses.
 */
export function fakeGh(routes: Record<string, unknown>, failures: Record<string, Error> = {}): Gh {
  return vi.fn<(args: string[]) => string>((args) => {
    const route = args.at(-1) ?? "";
    const failure = failures[route];
    if (failure !== undefined) throw failure;
    return JSON.stringify(routes[route]) ?? "";
  });
}

/** The error `execFileSync` throws when `gh` exits 1 with `stderr`. */
export function ghFailure(stderr: string): Error {
  return Object.assign(new Error(`Command failed: gh api\n${stderr}`), { stderr });
}

export function writeEvent(payload: unknown, name = "event.json"): string {
  const dir = mkdtempSync(join(tmpdir(), "check-issue-labels-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(payload));
  return path;
}

/** A comment body, or one a human wrote, as `run` takes it. */
export type Remark = string | { body: string; human: true };

/** Fires `payload` with the live issue and comment pages GitHub would return; ids count from 101. */
export function run(
  payload: LabelsEvent,
  live: LabelledIssue = payload.issue,
  pages: Remark[][] = [[]],
  failures: Record<string, Error> = {},
): Gh {
  let id = 100;
  const gh = fakeGh(
    {
      [issueRoute]: live,
      [commentsRoute]: pages.map((page) =>
        page.map((remark) => {
          id += 1;
          const { body, human } =
            typeof remark === "string" ? { body: remark, human: false } : remark;
          return { id, body, user: { type: human ? "User" : "Bot" } };
        }),
      ),
    },
    failures,
  );
  main({ GITHUB_EVENT_PATH: writeEvent(payload) }, gh);
  return gh;
}

export function posted(gh: Gh): string[][] {
  return gh.mock.calls.map(([args]) => args).filter((args) => args[0] === "issue");
}

export function deleted(gh: Gh): string[][] {
  return gh.mock.calls.map(([args]) => args).filter((args) => args.includes("DELETE"));
}

export const deletionRoute = (id: number): string => `repos/smonn/db/issues/comments/${id}`;

export function deletion(id: number): string[] {
  return ["api", "-X", "DELETE", deletionRoute(id)];
}

export function comment(gap: string): string[] {
  return [
    "issue",
    "comment",
    "7",
    "--repo",
    "smonn/db",
    "--body",
    `${MARKER}\nThis ready issue breaks the label rule in \`docs/agents/triage-labels.md\`: ${gap}. Give it exactly one \`priority:*\` label and exactly one of \`bug\` or \`enhancement\`.`,
  ];
}
