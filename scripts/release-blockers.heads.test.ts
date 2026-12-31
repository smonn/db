import { execFileSync } from "node:child_process";
import { beforeEach, expect, test, vi } from "vitest";
import { main } from "./release-blockers.ts";
import { blocker, ordinary, page, status, release, reply } from "./release-blockers.test-helper.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn<typeof execFileSync>() }));

const gh = vi.mocked(execFileSync);

beforeEach(() => {
  gh.mockReset();
});

test("opening, reopening and updating a release check the current head", () => {
  for (const sha of [release["headRefOid"], release["headRefOid"], "new-head"]) {
    reply(page("pullRequests", [ordinary, { ...release, headRefOid: sha }]));
    gh.mockReturnValueOnce("");
    reply(page("issues", []));
    main("1025");
    expect(status(-3, sha)["state"]).toBe("pending");
    expect(status(-1, sha)["state"]).toBe("success");
  }
  expect(gh.mock.calls[0]?.[1]?.at(-1)).toContain(
    "pullRequests(states:OPEN, first:100, after:$endCursor) {\n        totalCount nodes { number headRefName headRefOid isCrossRepository } pageInfo { hasNextPage endCursor }",
  );
});

test("an ordinary PR gets a pass without an issue read, even with a release PR open", () => {
  reply(page("pullRequests", [ordinary, release]));
  main("698");
  expect(gh).toHaveBeenCalledTimes(2);
  expect(status(1, ordinary["headRefOid"])).toMatchObject({
    state: "success",
    description: "Ordinary pull request.",
  });
});

test("a delayed event for a closed ordinary PR cannot race a release refresh", () => {
  reply(page("pullRequests", [release]));
  main("698");
  expect(gh).toHaveBeenCalledTimes(1);
});

test("issue events leave ordinary heads and fork branches alone", () => {
  reply(page("pullRequests", [ordinary, { ...release, isCrossRepository: true }]));
  main("releases");
  expect(gh).toHaveBeenCalledTimes(1);
});

test("a manual run backfills open PRs and a shared SHA never overrides a hold", () => {
  const same = { ...ordinary, number: 1, headRefOid: release["headRefOid"] };
  const fork = { ...release, number: 2, headRefOid: "other", isCrossRepository: true };
  reply(page("pullRequests", [same, ordinary], 4, true), page("pullRequests", [fork, release], 4));
  gh.mockReturnValueOnce("");
  reply(page("issues", [blocker]));
  main("all");
  expect(status(1, release["headRefOid"])["state"]).toBe("pending");
  expect(status(3, release["headRefOid"])["state"]).toBe("failure");
  expect(status(4, ordinary["headRefOid"])["state"]).toBe("success");
  expect(status(5, "other")["state"]).toBe("success");
  expect(gh).toHaveBeenCalledTimes(6);
});

test("refreshes each release branch, sharing one complete issue read", () => {
  const old = {
    ...release,
    number: 22,
    headRefName: "release-please--branches--1.x",
    headRefOid: "old",
  };
  reply(page("pullRequests", [ordinary, release, old]));
  gh.mockReturnValueOnce("").mockReturnValueOnce("");
  reply(page("issues", [blocker]));
  main("releases");
  expect(status(1, release["headRefOid"])["state"]).toBe("pending");
  expect(status(2, "old")["state"]).toBe("pending");
  expect(status(4, release["headRefOid"])["state"]).toBe("failure");
  expect(status(5, "old")["state"]).toBe("failure");
  expect(console.log).toHaveBeenCalledTimes(1);
});
