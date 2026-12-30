import { execFileSync } from "node:child_process";
import { beforeEach, expect, test, vi } from "vitest";
import { main } from "./release-blockers.ts";
import {
  afterClose,
  begin,
  blocker,
  closed,
  page,
  payload,
  release,
  reply,
} from "./release-blockers.test-helper.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn<typeof execFileSync>() }));

const gh = vi.mocked(execFileSync);

beforeEach(() => {
  gh.mockReset();
});

test("a blocker added after a pass replaces it on the same release head", () => {
  for (const issues of [[], [blocker]]) {
    reply(page("pullRequests", [release]));
    gh.mockReturnValueOnce('{"id":17}');
    reply(page("issues", issues));
    gh.mockReturnValueOnce("{}");
    main("releases");
  }
  const calls = gh.mock.calls;
  for (const start of [0, 4]) {
    expect(calls[start + 1]).toEqual([
      "gh",
      ["api", "-X", "POST", "repos/{owner}/{repo}/check-runs", "--input", "-"],
      {
        encoding: "utf8",
        input: JSON.stringify({
          name: "Release blockers",
          head_sha: release["headRefOid"],
          status: "in_progress",
        }),
      },
    ]);
  }
  expect(calls[3]).toEqual([
    "gh",
    ["api", "-X", "PATCH", "repos/{owner}/{repo}/check-runs/17", "--input", "-"],
    {
      encoding: "utf8",
      input: JSON.stringify({
        conclusion: "success",
        output: {
          title: "No release blockers",
          summary: "No open issues labeled release-blocker.",
        },
      }),
    },
  ]);
  expect(calls[7]).toEqual([
    "gh",
    ["api", "-X", "PATCH", "repos/{owner}/{repo}/check-runs/17", "--input", "-"],
    {
      encoding: "utf8",
      input: JSON.stringify({
        conclusion: "failure",
        output: {
          title: "Open release blockers",
          summary: "- [#1059](https://github.com/smonn/db/issues/1059)",
        },
      }),
    },
  ]);
});

test("a reopened issue on another page holds the release after the first loses its label", () => {
  const reopened = { ...closed, state: "OPEN" };
  begin();
  reply(page("issues", [blocker], 2, true), page("issues", [reopened], 2));
  main("releases");
  expect(payload(-1)).toMatchObject({
    conclusion: "failure",
    output: {
      summary:
        "- [#1059](https://github.com/smonn/db/issues/1059)\n- [#1048](https://github.com/smonn/db/issues/1048)",
    },
  });
  begin();
  reply(page("issues", [reopened]));
  main("releases");
  expect(payload(-1)).toMatchObject({
    conclusion: "failure",
    output: { summary: "- [#1048](https://github.com/smonn/db/issues/1048)" },
  });
});

test("the query excludes closed issues and labeled PRs when the last blocker closes", () => {
  begin();
  gh.mockImplementationOnce((_, args) => afterClose(String(args?.at(-1))));
  main("releases");
  expect(payload(-1)["conclusion"]).toBe("success");
  expect(gh).toHaveBeenNthCalledWith(
    3,
    "gh",
    [
      "api",
      "graphql",
      "--paginate",
      "--slurp",
      "-F",
      "owner={owner}",
      "-F",
      "name={repo}",
      "-f",
      expect.stringContaining(
        'issues(states:OPEN, labels:["release-blocker"], first:100, after:$endCursor) {\n        totalCount nodes { number url } pageInfo { hasNextPage endCursor }',
      ),
    ],
    { encoding: "utf8" },
  );
});
