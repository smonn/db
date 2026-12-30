import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { field, parseJson, record } from "./github-json.ts";

// GraphQL nodes from smonn/db on 2026-12-30.
const fixture = record(
  parseJson(readFileSync("scripts/fixtures/release-blockers.json", "utf8"), "fixture"),
  "$",
);
export const release: Record<string, unknown> = field(fixture, "release", record, "$");
export const ordinary: Record<string, unknown> = field(fixture, "ordinary", record, "$");
export const blocker: Record<string, unknown> = field(fixture, "blocker", record, "$");
export const closed: Record<string, unknown> = field(fixture, "closed", record, "$");
const pr = field(fixture, "pr", record, "$");

export function page(
  key: string,
  nodes: unknown[],
  totalCount: number = nodes.length,
  hasNextPage = false,
): object {
  return { data: { repository: { [key]: { nodes, totalCount, pageInfo: { hasNextPage } } } } };
}

export function afterClose(query: string): string {
  const matches = [closed, pr].filter(
    (node) =>
      (!query.includes("issues(") || node["__typename"] === "Issue") &&
      (!query.includes("states:OPEN") || node["state"] === "OPEN"),
  );
  return JSON.stringify([page("issues", matches)]);
}

export function issueResponse(response: unknown): string {
  return typeof response === "string" ? response : JSON.stringify(response);
}

export function reply(...pages: unknown[]): void {
  vi.mocked(execFileSync).mockReturnValueOnce(JSON.stringify(pages));
}

const runUrl = "https://github.com/smonn/db/actions/runs/17";

beforeEach(() => {
  vi.stubEnv("RUN_URL", runUrl);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

export function status(call: number, sha: unknown): Record<string, unknown> {
  const request = vi.mocked(execFileSync).mock.calls.at(call);
  expect(request?.[0]).toBe("gh");
  expect(request?.[1]).toEqual([
    "api",
    "-X",
    "POST",
    `repos/{owner}/{repo}/statuses/${String(sha)}`,
    "--input",
    "-",
  ]);
  const options = record(request?.[2], "options");
  const body = record(parseJson(String(options["input"]), "status"), "$");
  expect(body).toMatchObject({ context: "Release blockers", target_url: runUrl });
  return body;
}

export function begin(): void {
  reply(page("pullRequests", [release]));
  vi.mocked(execFileSync).mockReturnValueOnce("");
}
