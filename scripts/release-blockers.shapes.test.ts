import { execFileSync } from "node:child_process";
import { beforeEach, expect, test, vi } from "vitest";
import { main } from "./release-blockers.ts";
import {
  begin,
  blocker,
  issueResponse,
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

test.each([
  ["a malformed page", [null], "$[0]:"],
  ["no pages", [], "Incomplete issues list"],
  ["missing page", [page("issues", [], 1)], "Incomplete issues list"],
  [
    "changing count",
    [page("issues", [blocker], 2, true), page("issues", [], 1)],
    "Incomplete issues list",
  ],
  ["unfinished page", [page("issues", [], 0, true)], "Incomplete issues pagination"],
  ["duplicate issue", [page("issues", [blocker, blocker])], "Incomplete issues list"],
  [
    "partial GraphQL response",
    [{ ...page("issues", []), errors: [{}] }],
    "GraphQL returned errors",
  ],
  ["missing data", [{}], "$.data:"],
  ["missing repository", [{ data: {} }], "$.data.repository:"],
  ["missing issues", [{ data: { repository: {} } }], "$.data.repository.issues:"],
  ["missing node", [page("issues", [null])], "issues.nodes[0]:"],
  ["missing number", [page("issues", [{}])], "issues.number:"],
  ["missing url", [page("issues", [{ number: 1 }])], "issue.url:"],
  ["invalid JSON", "truncated", "gh api graphql: invalid JSON"],
] as const)("fails the check on %s", (_, response, message) => {
  begin();
  gh.mockReturnValueOnce(issueResponse(response));
  expect(() => {
    main("releases");
  }).toThrow(message);
  expect(payload(-1)).toEqual({
    conclusion: "failure",
    output: { title: "Release blockers unknown", summary: "Could not read all release blockers." },
  });
});

test("invalidates the old pass before reading issues and reports the API error", () => {
  begin();
  gh.mockImplementationOnce(() => {
    throw new Error("HTTP 403");
  });
  expect(() => {
    main("releases");
  }).toThrow("HTTP 403");
  expect(payload(1)["status"]).toBe("in_progress");
  expect(payload(3)["conclusion"]).toBe("failure");
});

test.each([
  ["headRefName", "pr.headRefName:"],
  ["headRefOid", "pr.headRefOid:"],
  ["isCrossRepository", "Missing isCrossRepository"],
])("a missing %s cannot turn a release into an ordinary pass", (key, error) => {
  reply(page("pullRequests", [{ ...release, [key]: null }]));
  expect(() => {
    main("all");
  }).toThrow(error);
  expect(gh).toHaveBeenCalledTimes(1);
});

test.each([
  ["not JSON", "check run: invalid JSON"],
  ["null", "$: expected object"],
  ["{}", "$.id:"],
])("stops if the new check has no id (%s)", (body, error) => {
  reply(page("pullRequests", [release]));
  gh.mockReturnValueOnce(body);
  expect(() => {
    main("releases");
  }).toThrow(error);
  expect(gh).toHaveBeenCalledTimes(2);
});
