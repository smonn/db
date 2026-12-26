import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { main } from "./check-mutation-schedule.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn<typeof execFileSync>() }));

const exec = vi.mocked(execFileSync);
const path =
  "repos/{owner}/{repo}/actions/workflows/mutation.yml/runs?branch=main&status=completed&per_page=2";
const sha = "32ad4b0958d6921b6f28d40ce84ae8e295a91aca";
const scheduled = { GITHUB_EVENT_NAME: "schedule", GITHUB_RUN_ID: "50726545496", GITHUB_SHA: sha };
const success = { id: 50726545495, head_sha: sha, conclusion: "success" };
const olderSuccess = { ...success, id: 49211333942 };

const runs = (...workflow_runs: (typeof success)[]) => {
  exec.mockReturnValue(JSON.stringify({ workflow_runs }));
};

beforeEach(() => {
  exec.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

test("skips a scheduled run when the previous completed Mutation run on main succeeded on its SHA", () => {
  runs(success);
  main(scheduled);
  expect(exec).toHaveBeenCalledExactlyOnceWith("gh", ["api", path], { encoding: "utf8" });
  expect(console.log).toHaveBeenCalledExactlyOnceWith("skip=true");
});

test.each([
  [
    "the previous run used a different SHA",
    [{ ...success, head_sha: "1769b35ca90866ab7e771f661bcb36dab179534c" }, olderSuccess],
  ],
  ["the previous run failed", [{ ...success, conclusion: "failure" }, olderSuccess]],
  ["the previous run was cancelled", [{ ...success, conclusion: "cancelled" }, olderSuccess]],
  ["there is no history", []],
  ["the current run is the only match", [{ ...success, id: Number(scheduled.GITHUB_RUN_ID) }]],
])("runs the shards when %s", (_reason, history) => {
  runs(...history);
  main(scheduled);
  expect(console.log).toHaveBeenCalledExactlyOnceWith("skip=false");
  expect(console.error).not.toHaveBeenCalled();
});

test("looks past the current run when its ID appears in the completed list", () => {
  runs({ ...success, id: Number(scheduled.GITHUB_RUN_ID), conclusion: "failure" }, success);
  main(scheduled);
  expect(console.log).toHaveBeenCalledExactlyOnceWith("skip=true");
});

test("manual dispatch runs without querying history", () => {
  main({ ...scheduled, GITHUB_EVENT_NAME: "workflow_dispatch" });
  expect(console.log).toHaveBeenCalledExactlyOnceWith("skip=false");
  expect(exec).not.toHaveBeenCalled();
});

test.each([
  ["invalid JSON", "<html>", /^gh api repos.*: invalid JSON/u],
  ["an invalid page", "[]", /^\$: expected object/u],
  ["a missing run list", "{}", /^\$\.workflow_runs: expected array/u],
])("runs the shards and logs an error on %s", (_reason, stdout, message) => {
  exec.mockReturnValue(stdout);
  main(scheduled);
  expect(console.log).toHaveBeenCalledExactlyOnceWith("skip=false");
  expect(console.error).toHaveBeenCalledExactlyOnceWith(
    "Could not read Mutation run history. Running mutation tests.",
    expect.any(Error),
  );
  expect(vi.mocked(console.error).mock.calls[0]?.[1]).toHaveProperty(
    "message",
    expect.stringMatching(message),
  );
});

test("runs the shards and logs the lookup error when gh fails", () => {
  const error = new Error("gh: HTTP 403");
  exec.mockImplementation(() => {
    throw error;
  });
  main(scheduled);
  expect(console.log).toHaveBeenCalledExactlyOnceWith("skip=false");
  expect(console.error).toHaveBeenCalledExactlyOnceWith(
    "Could not read Mutation run history. Running mutation tests.",
    error,
  );
});
