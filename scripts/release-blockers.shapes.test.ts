import { execFileSync } from "node:child_process";
import { beforeEach, expect, test, vi } from "vitest";
import { main } from "./release-blockers.ts";
import {
  begin,
  blocker,
  issueResponse,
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
  expect(status(-1, release["headRefOid"])).toMatchObject({
    state: "failure",
    description: "Could not read all release blockers.",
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
  expect(status(1, release["headRefOid"])["state"]).toBe("pending");
  expect(status(3, release["headRefOid"])["state"]).toBe("failure");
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

test("stops before reading issues when GitHub refuses the pending status", () => {
  reply(page("pullRequests", [release]));
  gh.mockImplementationOnce(() => {
    throw new Error("HTTP 422");
  });
  expect(() => {
    main("releases");
  }).toThrow("HTTP 422");
  expect(status(1, release["headRefOid"])["state"]).toBe("pending");
  expect(gh).toHaveBeenCalledTimes(2);
});

test("a failed final write leaves the release pending and fails the workflow", () => {
  begin();
  reply(page("issues", []));
  gh.mockImplementationOnce(() => {
    throw new Error("HTTP 403");
  });
  expect(() => {
    main("releases");
  }).toThrow("HTTP 403");
  expect(status(1, release["headRefOid"])["state"]).toBe("pending");
  expect(status(3, release["headRefOid"])["state"]).toBe("success");
  expect(gh).toHaveBeenCalledTimes(4);
});

test("an incomplete PR list fails the refresh before any status write", () => {
  reply(page("pullRequests", [release], 2));
  expect(() => {
    main("releases");
  }).toThrow("Incomplete pullRequests list");
  expect(gh).toHaveBeenCalledTimes(1);
});

test("a missing workflow URL cannot produce a status without a link", () => {
  vi.stubEnv("RUN_URL", undefined);
  reply(page("pullRequests", [release]));
  expect(() => {
    main("releases");
  }).toThrow("RUN_URL: expected string");
  expect(gh).toHaveBeenCalledTimes(1);
});
