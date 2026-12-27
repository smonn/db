import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { main, type PullRequestEvent, shouldRun, staleReviewLabels } from "./clear-stale-review.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn<typeof execFileSync>() }));

function event(labels: string[], rest: Partial<PullRequestEvent> = {}): PullRequestEvent {
  return {
    action: "labeled",
    label: { name: "review:needed" },
    pull_request: { number: 9, labels: labels.map((name) => ({ name })) },
    repository: { full_name: "smonn/db" },
    ...rest,
  };
}

describe("shouldRun", () => {
  test("runs when review:needed is added", () => {
    expect(shouldRun(event([]))).toBe(true);
  });

  test("ignores a different label being added", () => {
    expect(shouldRun(event([], { label: { name: "review:approved" } }))).toBe(false);
  });

  test("ignores an action other than labeled", () => {
    expect(shouldRun(event([], { action: "opened" }))).toBe(false);
    const { label: _label, ...noLabel } = event([]);
    expect(shouldRun(noLabel)).toBe(false);
  });
});

describe("staleReviewLabels", () => {
  test("lists every other review label while review:needed is live", () => {
    const live = ["review:needed", "review:approved", "review:blocked", "area:tooling"];
    expect(staleReviewLabels(live)).toEqual(["review:approved", "review:blocked"]);
  });

  test("lists nothing when review:needed is the only review label", () => {
    expect(staleReviewLabels(["review:needed", "area:tooling"])).toEqual([]);
  });

  test("lists nothing once review:needed is gone", () => {
    expect(staleReviewLabels(["review:approved"])).toEqual([]);
  });
});

const ghReturning = (live: string[]) =>
  vi.fn<(args: string[]) => string>((args) => (args[1] === "view" ? live.join("\n") + "\n" : ""));

describe("main", () => {
  let dir: string;
  const write = (payload: unknown): string => {
    const path = join(dir, "event.json");
    writeFileSync(path, JSON.stringify(payload));
    return path;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "clear-stale-review-"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.exitCode = undefined;
    vi.mocked(execFileSync).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  const view = [
    "pr",
    "view",
    "9",
    "--repo",
    "smonn/db",
    "--json",
    "labels",
    "--jq",
    ".labels[].name",
  ];
  test("removes the other review labels that are live, in one call", () => {
    const gh = ghReturning(["review:needed", "review:approved", "area:tooling"]);
    main({ GITHUB_EVENT_PATH: write(event(["review:needed", "review:blocked"])) }, gh);
    expect(gh.mock.calls).toEqual([
      [view],
      [["pr", "edit", "9", "--repo", "smonn/db", "--remove-label", "review:approved"]],
    ]);
  });

  test("edits nothing when review:needed is no longer live", () => {
    const gh = ghReturning(["review:approved"]);
    main({ GITHUB_EVENT_PATH: write(event(["review:needed", "review:approved"])) }, gh);
    expect(gh.mock.calls).toEqual([[view]]);
  });

  test("edits nothing when the live labels read fails", () => {
    const gh = vi.fn<(args: string[]) => string>(() => {
      throw new Error("gh failed");
    });
    const file = write(event(["review:needed", "review:approved"]));
    expect(() => {
      main({ GITHUB_EVENT_PATH: file }, gh);
    }).toThrow("gh failed");
    expect(gh).toHaveBeenCalledTimes(1);
  });

  test("reads nothing when the event is not review:needed being added", () => {
    const gh = ghReturning([]);
    main({ GITHUB_EVENT_PATH: write(event([], { action: "opened" })) }, gh);
    expect(gh).not.toHaveBeenCalled();
  });

  test("runs gh capturing its output when given no runner", () => {
    vi.mocked(execFileSync).mockReturnValueOnce("review:needed\nreview:approved\n");
    main({ GITHUB_EVENT_PATH: write(event(["review:needed"])) });
    expect(execFileSync).toHaveBeenCalledWith("gh", view, {
      encoding: "utf8",
      stdio: ["inherit", "pipe", "inherit"],
    });
    expect(execFileSync).toHaveBeenCalledTimes(2);
  });

  test("fails without GITHUB_EVENT_PATH", () => {
    const gh = ghReturning([]);
    main({}, gh);
    expect(process.exitCode).toBe(1);
    expect(gh).not.toHaveBeenCalled();
  });

  test.each([
    ["the repository", { repository: {} }, "$.repository.full_name"],
    ["the label", { label: {} }, "$.label.name"],
  ])("names the path of a bad %s", (_name, bad, path) => {
    const file = write({ ...event(["review:needed"]), ...bad });
    expect(() => {
      main({ GITHUB_EVENT_PATH: file }, ghReturning([]));
    }).toThrow(path);
  });

  test("names the bad field in a malformed payload", () => {
    const path = write({ action: "labeled", pull_request: { number: "9" }, repository: {} });
    expect(() => {
      main({ GITHUB_EVENT_PATH: path }, ghReturning([]));
    }).toThrow("$.pull_request.number");
  });
});
