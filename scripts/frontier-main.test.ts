import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { main } from "./frontier.ts";
import { ghReturns, issue } from "./frontier.test-helper.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn<typeof spawnSync>() }));

const reply = (stdout: string): SpawnSyncReturns<string> => ({
  pid: 0,
  output: [],
  stdout,
  stderr: "",
  status: 0,
  signal: null,
});

const assigned = (login: string, day: number) => ({
  event: "assigned",
  assignee: { login },
  created_at: `2026-12-${day}T00:00:00Z`,
});

describe("main", () => {
  const spawn = vi.mocked(spawnSync);
  const exit = vi.fn<typeof process.exit>((code) => {
    throw new Error(`exit ${code}`);
  });
  const openIssues =
    "repos/{owner}/{repo}/issues?state=open&sort=created&direction=asc&per_page=100";

  beforeEach(() => {
    spawn.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    exit.mockClear();
    vi.spyOn(process, "exit").mockImplementation(exit);
  });

  const argv = process.argv;

  afterEach(() => {
    process.argv = argv;
    vi.restoreAllMocks();
  });

  test("prints the takeable children and reports a claimed child on stderr", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [
        issue(8),
        issue(947, {
          title: "Slice v0.6 into implementation issues",
          assignees: [{ login: "smonn" }],
        }),
        issue(10),
        issue(12, { labels: [] }),
      ],
      "repos/{owner}/{repo}/issues/8/dependencies/blocked_by": [issue(1, { state: "closed" })],
      "repos/{owner}/{repo}/issues/10/dependencies/blocked_by": [issue(2)],
      "repos/{owner}/{repo}/issues/12/dependencies/blocked_by": [],
      "repos/{owner}/{repo}/issues/947/timeline": readFileSync(
        new URL("./fixtures/frontier/947-timeline.json", import.meta.url),
        "utf8",
      ),
    });
    main("5");
    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      "#8 Ticket 8 [wayfinder:grilling]\n#12 Ticket 12",
    );
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      "claimed #947 Slice v0.6 into implementation issues [wayfinder:grilling] by @smonn (2026-12-21T11:23:17Z)",
    );
    expect(exit).not.toHaveBeenCalled();
    expect(spawn.mock.calls[0]).toEqual([
      "gh",
      ["api", "--paginate", "--slurp", "repos/{owner}/{repo}/issues/5/sub_issues"],
      { encoding: "utf8" },
    ]);
  });

  test("says so when no child is on the frontier", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [
        issue(8, { state: "closed", assignees: [{ login: "smonn" }] }),
      ],
      "repos/{owner}/{repo}/issues/5": { body: "[Done](https://github.com/smonn/db/issues/8)" },
    });
    main("5");
    expect(console.log).toHaveBeenCalledExactlyOnceWith("No frontier tickets.");
    expect(console.warn).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  test("uses the latest assignment to any current assignee across timeline pages", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [
        issue(8, { assignees: [{ login: "smonn" }, { login: "current" }] }),
      ],
      "repos/{owner}/{repo}/issues/8/timeline": JSON.stringify([
        [assigned("smonn", 20)],
        [assigned("current", 21), assigned("former", 22), assigned("current", 19)],
      ]),
    });
    main("5");
    expect(console.log).toHaveBeenCalledExactlyOnceWith("No frontier tickets.");
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      "claimed #8 Ticket 8 [wayfinder:grilling] by @smonn, @current (2026-12-21T00:00:00Z)",
    );
  });

  test.each([
    ["missing the assignment", { "repos/{owner}/{repo}/issues/8/timeline": "[[]]" }],
    ["unavailable", {}],
  ])("still reports the assignee and succeeds when the timeline is %s", (_name, timeline) => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [issue(8, { assignees: [{ login: "smonn" }] })],
      ...timeline,
    });
    main("5");
    expect(console.log).toHaveBeenCalledExactlyOnceWith("No frontier tickets.");
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      "claimed #8 Ticket 8 [wayfinder:grilling] by @smonn (assignment date unavailable)",
    );
    expect(exit).not.toHaveBeenCalled();
  });

  test("warns after the frontier lines for each closed child the map body does not link", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [
        issue(8, { state: "closed" }),
        issue(9, { state: "closed" }),
        issue(10),
      ],
      "repos/{owner}/{repo}/issues/10/dependencies/blocked_by": [],
      "repos/{owner}/{repo}/issues/5": { body: "[Done](https://github.com/smonn/db/issues/8)" },
    });
    main("5");
    expect(console.log).toHaveBeenCalledWith("#10 Ticket 10 [wayfinder:grilling]");
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      "warning: closed #9 Ticket 9 [wayfinder:grilling] is not linked in the map body (https://github.com/smonn/db/issues/9)",
    );
  });

  test("treats a map with no body as linking nothing", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [issue(8, { state: "closed" })],
      "repos/{owner}/{repo}/issues/5": { body: null },
    });
    main("5");
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test("leaves the output alone and skips the body read when no child is closed", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [issue(8)],
      "repos/{owner}/{repo}/issues/8/dependencies/blocked_by": [],
    });
    main("5");
    expect(console.warn).not.toHaveBeenCalled();
    expect(spawn.mock.calls.map((call) => call[1]?.at(-1))).not.toContain(
      "repos/{owner}/{repo}/issues/5",
    );
  });

  test("reads the map's body with gh api", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [issue(8, { state: "closed" })],
      "repos/{owner}/{repo}/issues/5": { body: "" },
    });
    main("5");
    expect(spawn.mock.calls[1]).toEqual([
      "gh",
      ["api", "repos/{owner}/{repo}/issues/5"],
      { encoding: "utf8" },
    ]);
  });

  test.each([
    ["not JSON", "oops", "gh api repos/{owner}/{repo}/issues/5: invalid JSON"],
    ["not an object", "[]", "$: expected object, got array"],
    ["a body that is not text", '{"body":5}', "$.body: expected string, got number"],
  ])("exits 1 when the map's body read is %s", (_name, stdout, message) => {
    spawn
      .mockReturnValueOnce(reply(JSON.stringify([[issue(8, { state: "closed" })]])))
      .mockReturnValueOnce(reply(stdout));
    expect(() => {
      main("5");
    }).toThrow("exit 1");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  test("names the issues path when the issue list is not JSON", () => {
    spawn.mockReturnValue({
      pid: 0,
      output: [],
      stdout: "oops",
      stderr: "",
      status: 0,
      signal: null,
    });
    expect(() => {
      main("5");
    }).toThrow("exit 1");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("gh api repos/{owner}/{repo}/issues/5/sub_issues: invalid JSON"),
    );
  });

  test("prints the gh error and exits 1 when the map body read fails", () => {
    ghReturns(spawn, {
      "repos/{owner}/{repo}/issues/5/sub_issues": [issue(8, { state: "closed" })],
    });
    expect(() => {
      main("5");
    }).toThrow("exit 1");
    expect(console.error).toHaveBeenCalledWith(
      "gh api repos/{owner}/{repo}/issues/5 failed:\nno route repos/{owner}/{repo}/issues/5",
    );
  });

  test("with no map, prints every open ticket that has no open blocker", () => {
    const renovate = { login: "renovate[bot]" };
    ghReturns(spawn, {
      [openIssues]: [
        issue(8, { labels: [] }),
        issue(9, { assignees: [{ login: "smonn" }] }),
        issue(10),
        issue(11, { state: "closed" }),
        issue(30, { pull_request: {} }),
        issue(44, { sub_issues_summary: { total: 6 } }),
        issue(45, { sub_issues_summary: { total: 0 } }),
        issue(50, { labels: [{ name: "wayfinder:map" }] }),
        issue(89, { title: "Dependency Dashboard", user: renovate }),
        issue(90, { title: "Dependency Dashboard" }),
        issue(91, { title: "Action Required: Fix Renovate Configuration", user: renovate }),
      ],
      "repos/{owner}/{repo}/issues/8/dependencies/blocked_by": [issue(1, { state: "closed" })],
      "repos/{owner}/{repo}/issues/10/dependencies/blocked_by": [issue(2)],
      "repos/{owner}/{repo}/issues/45/dependencies/blocked_by": [],
      "repos/{owner}/{repo}/issues/90/dependencies/blocked_by": [],
      "repos/{owner}/{repo}/issues/91/dependencies/blocked_by": [],
    });
    process.argv = ["node", "scripts/frontier.ts"];
    main();
    expect(console.warn).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      [
        "#8 Ticket 8",
        "#45 Ticket 45 [wayfinder:grilling]",
        "#90 Dependency Dashboard [wayfinder:grilling]",
        "#91 Action Required: Fix Renovate Configuration [wayfinder:grilling]",
      ].join("\n"),
    );
  });

  test("with no map, lists open issues oldest first", () => {
    ghReturns(spawn, { [openIssues]: [] });
    process.argv = ["node", "scripts/frontier.ts"];
    main();
    expect(console.log).toHaveBeenCalledWith("No frontier tickets.");
    expect(spawn.mock.calls[0]?.[1]).toEqual(["api", "--paginate", "--slurp", openIssues]);
  });

  test("prints usage and exits 2 for a map number that is not a positive integer", () => {
    for (const arg of ["", "abc", "0", "-3", "1.5"]) {
      expect(() => {
        main(arg);
      }).toThrow("exit 2");
    }
    expect(console.error).toHaveBeenCalledWith(
      "Usage: node scripts/frontier.ts [map issue number]",
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  test("prints the gh error and exits 1 when gh fails", () => {
    ghReturns(spawn, {});
    expect(() => {
      main("5");
    }).toThrow("exit 1");
    expect(console.error).toHaveBeenCalledWith(
      "gh api repos/{owner}/{repo}/issues/5/sub_issues failed:\nno route repos/{owner}/{repo}/issues/5/sub_issues",
    );
  });

  test("prints a thrown non-Error value as is", () => {
    spawn.mockImplementation(() => {
      // oxlint-disable-next-line eslint/no-throw-literal, typescript/only-throw-error -- main's non-Error branch is the subject.
      throw "boom";
    });
    expect(() => {
      main("5");
    }).toThrow("exit 1");
    expect(console.error).toHaveBeenCalledWith("boom");
  });
});
