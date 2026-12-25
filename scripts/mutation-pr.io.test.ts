import { beforeEach, expect, test, vi } from "vitest";

const { execFileSync, appendFileSync, existsSync, readFileSync, rmSync, mutatedFiles } = vi.hoisted(
  () => ({
    execFileSync: vi.fn<(...args: unknown[]) => string>(),
    appendFileSync: vi.fn<(...args: unknown[]) => void>(),
    existsSync: vi.fn<(...args: unknown[]) => boolean>(),
    readFileSync: vi.fn<(...args: unknown[]) => string>(),
    rmSync: vi.fn<(...args: unknown[]) => void>(),
    mutatedFiles: vi.fn<(...args: unknown[]) => string[]>(),
  }),
);

vi.mock("node:child_process", () => ({ execFileSync }));
vi.mock("node:fs", () => ({ appendFileSync, existsSync, readFileSync, rmSync }));
vi.mock("./mark-stryker-disables.ts", () => ({ mutatedFiles }));

const { realDeps } = await import("./mutation-pr.ts");

beforeEach(() => {
  vi.resetAllMocks();
});

test("git runs git and returns its output as text", () => {
  execFileSync.mockReturnValue("out");
  expect(realDeps({}).git(["diff"])).toBe("out");
  expect(execFileSync).toHaveBeenCalledExactlyOnceWith("git", ["diff"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
});

test("stryker runs the local binary on the ranges without static mutants, allowing an empty run, with its output passed through", () => {
  realDeps({}).stryker(["a.ts:1-2", "b.ts:3-3"]);
  expect(execFileSync).toHaveBeenCalledExactlyOnceWith(
    "node_modules/.bin/stryker",
    [
      "run",
      "--allowEmpty",
      "--ignoreStatic",
      "--fileLogLevel",
      "info",
      "--mutate",
      "a.ts:1-2,b.ts:3-3",
    ],
    { stdio: "inherit" },
  );
});

test("stryker removes the report and log an earlier run left, before it runs", () => {
  const calls: string[] = [];
  rmSync.mockImplementation(() => {
    calls.push("rm");
  });
  execFileSync.mockImplementation(() => {
    calls.push("stryker");
    return "";
  });
  realDeps({}).stryker(["a.ts"]);
  expect(rmSync.mock.calls).toEqual([
    ["reports/mutation/mutation.json", { force: true }],
    ["stryker.log", { force: true }],
  ]);
  expect(calls).toEqual(["rm", "rm", "stryker"]);
});

test("mutable expands every mutate glob from the working directory", () => {
  mutatedFiles.mockReturnValue(["src/a.ts"]);
  expect(realDeps({}).mutable()).toEqual(["src/a.ts"]);
  expect(mutatedFiles.mock.calls[0]?.[1]).toBe(process.cwd());
  expect(mutatedFiles.mock.calls[0]?.[0]).toContain("scripts/**/*.ts");
  expect(mutatedFiles.mock.calls[0]?.[0]).toContain("src/runtime/**/*.ts");
});

test("source reads a file as text", () => {
  readFileSync.mockReturnValue("text");
  expect(realDeps({}).source("src/a.ts")).toBe("text");
  expect(readFileSync).toHaveBeenCalledExactlyOnceWith("src/a.ts", "utf8");
});

test("report is undefined when Stryker wrote none", () => {
  existsSync.mockReturnValue(false);
  expect(realDeps({}).report()).toBeUndefined();
  expect(readFileSync).not.toHaveBeenCalled();
});

test("report parses Stryker's JSON report", () => {
  existsSync.mockReturnValue(true);
  readFileSync.mockReturnValue('{"files":{}}');
  expect(realDeps({}).report()).toEqual({ files: {} });
  expect(readFileSync).toHaveBeenCalledExactlyOnceWith("reports/mutation/mutation.json", "utf8");
});

test("log reads Stryker's log as text", () => {
  readFileSync.mockReturnValue("text");
  expect(realDeps({}).log()).toBe("text");
  expect(readFileSync).toHaveBeenCalledExactlyOnceWith("stryker.log", "utf8");
});

test("now reads the clock", () => {
  expect(Math.abs(realDeps({}).now() - Date.now())).toBeLessThan(1000);
});

test("write appends to the job summary file", () => {
  realDeps({ GITHUB_STEP_SUMMARY: "/tmp/summary.md" }).write("text");
  expect(appendFileSync).toHaveBeenCalledExactlyOnceWith("/tmp/summary.md", "text");
});

test("write prints to stdout when no summary file is set, also when it is empty", () => {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  realDeps({}).write("one");
  realDeps({ GITHUB_STEP_SUMMARY: "" }).write("two");
  expect(stdout.mock.calls).toEqual([["one"], ["two"]]);
  expect(appendFileSync).not.toHaveBeenCalled();
  stdout.mockRestore();
});
