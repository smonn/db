import { execFileSync } from "node:child_process";
import { beforeEach, expect, test, vi } from "vitest";
import { main } from "./release-blockers.ts";
import {
  afterClose,
  begin,
  blocker,
  closed,
  page,
  status,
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
    begin();
    reply(page("issues", issues));
    gh.mockReturnValueOnce("");
    main("releases");
  }
  const sha = release["headRefOid"];
  for (const call of [1, 5]) {
    expect(status(call, sha)).toMatchObject({
      state: "pending",
      description: "Checking release blockers.",
    });
  }
  expect(status(3, sha)).toMatchObject({
    state: "success",
    description: "No open issues labeled release-blocker.",
  });
  expect(status(7, sha)).toMatchObject({
    state: "failure",
    description: "Open release blockers (1). See the run summary.",
  });
  expect(console.log).toHaveBeenLastCalledWith(
    "## Open release blockers\n\n- [#1059](https://github.com/smonn/db/issues/1059)",
  );
});

test("a reopened issue on another page holds the release after the first loses its label", () => {
  const reopened = { ...closed, state: "OPEN" };
  begin();
  reply(page("issues", [blocker], 2, true), page("issues", [reopened], 2));
  main("releases");
  expect(status(-1, release["headRefOid"])).toMatchObject({
    state: "failure",
    description: "Open release blockers (2). See the run summary.",
  });
  expect(console.log).toHaveBeenLastCalledWith(
    "## Open release blockers\n\n- [#1059](https://github.com/smonn/db/issues/1059)\n- [#1048](https://github.com/smonn/db/issues/1048)",
  );
  begin();
  reply(page("issues", [reopened]));
  main("releases");
  expect(status(-1, release["headRefOid"])["state"]).toBe("failure");
  expect(console.log).toHaveBeenLastCalledWith(
    "## Open release blockers\n\n- [#1048](https://github.com/smonn/db/issues/1048)",
  );
});

test("the query excludes closed issues and labeled PRs when the last blocker closes", () => {
  begin();
  gh.mockImplementationOnce((_, args) => afterClose(String(args?.at(-1))));
  main("releases");
  expect(status(-1, release["headRefOid"])["state"]).toBe("success");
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
