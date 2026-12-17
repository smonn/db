import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { main, summarize, windowStart, type Run } from "./check-startup-failures.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn<typeof spawnSync>() }));

const spawn = vi.mocked(spawnSync);

/** A payload recorded from `gh api` on 2026-12-17, trimmed to the fields the check reads. */
const recorded = readFileSync(
  new URL("./fixtures/startup-failures/runs.json", import.meta.url),
  "utf8",
);

const now = new Date("2026-12-17T12:30:45.678Z");
const path =
  "repos/{owner}/{repo}/actions/runs?status=startup_failure&per_page=100&created=>=2026-12-09T12:30:45Z";

function reply(stdout: string, status = 0, stderr = ""): void {
  spawn.mockReturnValue({
    pid: 0,
    output: [],
    signal: null,
    stdout,
    stderr,
    status,
  });
}

const run = (overrides: Partial<Run>): Run => ({
  name: "Release",
  path: ".github/workflows/release.yml",
  html_url: "https://github.com/smonn/db/actions/runs/1",
  created_at: "2026-12-15T00:00:00Z",
  ...overrides,
});

const pages = (...runs: Run[][]): string =>
  JSON.stringify(runs.map((page) => ({ total_count: page.length, workflow_runs: page })));

beforeEach(() => {
  spawn.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("windowStart", () => {
  test("is eight days before now, to the second, in the form the created filter takes", () => {
    expect(windowStart(now)).toBe("2026-12-09T12:30:45Z");
  });
});

describe("summarize", () => {
  test("names each workflow with its failure count and its latest run, however the runs are ordered", () => {
    const runs = [
      run({ created_at: "2026-12-12T00:00:00Z", html_url: "https://example.test/2" }),
      run({ created_at: "2026-12-16T00:00:00Z", html_url: "https://example.test/4" }),
      run({ created_at: "2026-12-14T00:00:00Z", html_url: "https://example.test/3" }),
    ];
    expect(summarize(runs)).toEqual(["Release: 3 startup failures, latest https://example.test/4"]);
  });

  test("keeps the run GitHub lists first when two were created in the same second", () => {
    const runs = [
      run({ html_url: "https://example.test/first" }),
      run({ html_url: "https://example.test/second" }),
    ];
    expect(summarize(runs)).toEqual([
      "Release: 2 startup failures, latest https://example.test/first",
    ]);
  });

  test("uses the singular for one failure", () => {
    expect(summarize([run({})])).toEqual([
      "Release: 1 startup failure, latest https://github.com/smonn/db/actions/runs/1",
    ]);
  });

  test("lists the workflow with the most failures first, and counts each workflow apart", () => {
    const other = { name: "Publish", path: ".github/workflows/publish.yml" };
    const third = { name: "Docs", path: ".github/workflows/docs.yml" };
    const runs = [
      run({}),
      run(third),
      run(other),
      run({}),
      run(other),
      run(other),
      run({}),
      run({}),
    ];
    expect(summarize(runs).map((line) => line.split(":")[0])).toEqual([
      "Release",
      "Publish",
      "Docs",
    ]);
  });

  test("names a run by its path when GitHub gives it no name", () => {
    expect(summarize([run({ name: null })])[0]).toMatch(/^\.github\/workflows\/release\.yml: 1 /u);
  });

  test("lists nothing for no runs", () => {
    expect(summarize([])).toEqual([]);
  });
});

describe("main", () => {
  test("fails, naming the workflow, its count, and a link to its latest run", () => {
    reply(recorded);
    main(now);
    expect(console.log).toHaveBeenCalledWith(
      "Clear stale review: 19 startup failures, latest https://github.com/smonn/db/actions/runs/49940823168",
    );
    expect(process.exitCode).toBe(1);
  });

  test("asks only for startup failures in the window, over every page, through a read-only call", () => {
    reply(recorded);
    main(now);
    expect(spawn).toHaveBeenCalledExactlyOnceWith("gh", ["api", "--paginate", "--slurp", path], {
      encoding: "utf8",
    });
  });

  test("prints one line for each workflow", () => {
    reply(pages([run({}), run({ name: "Publish", path: ".github/workflows/publish.yml" })]));
    main(now);
    expect(console.log).toHaveBeenCalledWith(
      [
        "Release: 1 startup failure, latest https://github.com/smonn/db/actions/runs/1",
        "Publish: 1 startup failure, latest https://github.com/smonn/db/actions/runs/1",
      ].join("\n"),
    );
  });

  test("joins the runs of every page", () => {
    reply(
      pages(
        [run({})],
        [run({ html_url: "https://example.test/9", created_at: "2026-12-16T00:00:00Z" })],
      ),
    );
    main(now);
    expect(console.log).toHaveBeenCalledWith(
      "Release: 2 startup failures, latest https://example.test/9",
    );
  });

  test("passes, and says so, when no run failed at startup", () => {
    reply(pages([]));
    main(now);
    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      "No workflow had a startup failure in the past 8 days.",
    );
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  test("fails, without saying it passed, when gh can't read the run list", () => {
    reply("", 1, "gh: Resource not accessible by integration (HTTP 403)\n");
    main(now);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      `gh api ${path} failed:\ngh: Resource not accessible by integration (HTTP 403)`,
    );
    expect(console.log).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  test.each([
    ["is not JSON", "<html>", /^gh api repos.*created=>=2026-12-09T12:30:45Z: invalid JSON/u],
    ["has no workflow_runs", JSON.stringify([{ total_count: 0 }]), /\$\[0\]\.workflow_runs/u],
    [
      "holds a run without a link",
      JSON.stringify([{ workflow_runs: [{ ...run({}), html_url: 3 }] }]),
      /html_url/u,
    ],
  ])("fails, without saying it passed, when the reply %s", (_name, stdout, message) => {
    reply(stdout);
    main(now);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(message));
    expect(console.log).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  test("reads the window from the clock when it is given no time", () => {
    vi.useFakeTimers({ now });
    reply(pages([]));
    main();
    vi.useRealTimers();
    expect(spawn.mock.calls[0]?.[1]).toContain(path);
  });
});

describe("the Startup failures workflow", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/startup-failures.yml", import.meta.url),
    "utf8",
  );

  test("grants its token read access only", () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n {2}actions: read\n\n/mu);
    expect(workflow).not.toMatch(/: write/u);
  });

  test("runs weekly and by hand", () => {
    expect(workflow).toMatch(/schedule:\n\s+- cron: "[^"]+ \* \* \d"/u);
    expect(workflow).toMatch(/workflow_dispatch:/u);
  });
});
