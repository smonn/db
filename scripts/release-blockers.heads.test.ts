import { execFileSync } from "node:child_process";
import { beforeEach, expect, test, vi } from "vitest";
import { main } from "./release-blockers.ts";
import {
  blocker,
  ordinary,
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

test("opening, reopening and updating a release check the current head", () => {
  for (const sha of [release["headRefOid"], release["headRefOid"], "new-head"]) {
    reply(page("pullRequests", [ordinary, { ...release, headRefOid: sha }]));
    gh.mockReturnValueOnce('{"id":43}');
    reply(page("issues", []));
    main("1025");
    expect(payload(-3)["head_sha"]).toBe(sha);
    expect(payload(-1)["conclusion"]).toBe("success");
  }
  expect(gh.mock.calls[0]?.[1]?.at(-1)).toContain(
    "pullRequests(states:OPEN, first:100, after:$endCursor) {\n        totalCount nodes { number headRefName headRefOid isCrossRepository } pageInfo { hasNextPage endCursor }",
  );
});

test("an ordinary PR gets a pass without an issue read, even with a release PR open", () => {
  reply(page("pullRequests", [ordinary, release]));
  main("698");
  expect(gh).toHaveBeenCalledTimes(2);
  expect(gh.mock.calls[1]?.[1]).toEqual([
    "api",
    "-X",
    "POST",
    "repos/{owner}/{repo}/check-runs",
    "--input",
    "-",
  ]);
  expect(payload(1)).toEqual({
    name: "Release blockers",
    head_sha: ordinary["headRefOid"],
    conclusion: "success",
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
  gh.mockReturnValueOnce('{"id":33}');
  reply(page("issues", [blocker]));
  main("all");
  expect(payload(1)["head_sha"]).toBe(release["headRefOid"]);
  expect(payload(3)["conclusion"]).toBe("failure");
  expect(payload(4)).toMatchObject({ head_sha: ordinary["headRefOid"], conclusion: "success" });
  expect(payload(5)).toMatchObject({ head_sha: "other", conclusion: "success" });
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
  gh.mockReturnValueOnce('{"id":88}').mockReturnValueOnce('{"id":99}');
  reply(page("issues", [blocker]));
  main("releases");
  expect(payload(1)["head_sha"]).toBe(release["headRefOid"]);
  expect(payload(2)["head_sha"]).toBe("old");
  expect(payload(4)["conclusion"]).toBe("failure");
  expect(payload(5)["conclusion"]).toBe("failure");
  expect(gh.mock.calls[4]?.[1]).toContain("repos/{owner}/{repo}/check-runs/88");
  expect(gh.mock.calls[5]?.[1]).toContain("repos/{owner}/{repo}/check-runs/99");
});
