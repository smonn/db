import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { main } from "./test-repeat.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn<typeof spawnSync>() }));

const file = "scripts/test-repeat.test.ts";
const spawn = vi.mocked(spawnSync);
const coverageArgs: unknown[] = [
  "--coverage",
  "--coverage.reporter=json-summary",
  expect.stringMatching(/^--coverage\.reportsDirectory=.+\/coverage$/u),
  "--coverage.thresholds.lines=0",
  "--coverage.thresholds.statements=0",
  "--coverage.thresholds.functions=0",
  "--coverage.thresholds.branches=0",
];

function run(status: number, ...assertions: [string, string][]): void {
  reportFrom(status, [
    {
      name: resolve(file),
      assertionResults: assertions.map(([fullName, outcome]) => ({ fullName, status: outcome })),
    },
  ]);
}

function reportFrom(status: number, testResults: unknown[]): void {
  spawn.mockImplementationOnce((_command, args) => {
    const report = String(args?.at(-1));
    writeFileSync(report, JSON.stringify({ testResults }));
    return {
      pid: 0,
      output: [],
      stdout: "",
      stderr: "",
      status,
      signal: null,
    } satisfies SpawnSyncReturns<string>;
  });
}

beforeEach(() => {
  spawn.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

test("counts each test over fresh runs and exits successfully when they all pass", () => {
  run(0, ["connect first", "passed"], ["reconnect first", "passed"]);
  run(0, ["reconnect first", "passed"], ["connect first", "passed"]);
  main([file, "2"]);
  expect(process.exitCode).toBe(0);
  expect(console.log).toHaveBeenCalledWith("connect first: 2 passed, 0 failed");
  expect(console.log).toHaveBeenCalledWith("reconnect first: 2 passed, 0 failed");
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(spawn.mock.calls[0]?.[1]).not.toContain("--coverage");
});

test("rejects an unknown assertion status from a later run", () => {
  run(0, ["connect", "passed"]);
  run(0, ["connect", "bogus"]);

  main([file, "2"]);

  expect(process.exitCode).toBe(2);
  const message: unknown = expect.stringContaining('.status: expected "passed" | "failed"');
  expect(console.error).toHaveBeenCalledWith(expect.objectContaining({ message }));
});

test.each([
  { flags: [], expected: [] },
  { flags: ["--coverage"], expected: coverageArgs },
])("counts a failed run and keeps running with flags $flags", ({ flags, expected }) => {
  run(1, ["connect first", "failed"], ["reconnect first", "passed"], ["disabled", "pending"]);
  run(0, ["connect first", "passed"], ["reconnect first", "passed"], ["disabled", "pending"]);
  main([file, "2", ...flags]);
  expect(process.exitCode).toBe(1);
  expect(console.log).toHaveBeenCalledWith("connect first: 1 passed, 1 failed");
  expect(console.log).toHaveBeenCalledWith("reconnect first: 2 passed, 0 failed");
  expect(console.log).toHaveBeenCalledWith("disabled: 0 passed, 0 failed");
  expect(spawn).toHaveBeenNthCalledWith(
    1,
    "pnpm",
    [
      "exec",
      "vitest",
      "run",
      resolve(file),
      "--reporter=dot",
      "--reporter=json",
      ...expected,
      "--outputFile",
      expect.stringMatching(/\/run-1\.json$/u),
    ],
    { stdio: "inherit" },
  );
  expect(spawn.mock.calls[1]?.[1]?.at(-1)).toMatch(/\/run-2\.json$/u);
});

test("prints the run totals after each run, so a stopped command still shows them", () => {
  run(1, ["connect", "failed"], ["reconnect", "failed"]);
  run(0, ["connect", "passed"], ["reconnect", "passed"]);
  spawn.mockImplementationOnce(() => {
    throw new Error("stopped");
  });
  main([file, "3"]);
  expect(vi.mocked(console.log).mock.calls).toStrictEqual([
    ["Runs after 1 of 3: 0 passed, 1 failed"],
    ["Runs after 2 of 3: 1 passed, 1 failed"],
  ]);
});

test("reports duplicate test names separately and cleans up the reports", () => {
  run(0, ["connect", "passed"], ["connect", "passed"]);
  run(1, ["connect", "failed"], ["connect", "passed"]);
  main([file, "2"]);
  expect(console.log).toHaveBeenCalledWith("connect: 1 passed, 1 failed");
  expect(console.log).toHaveBeenCalledWith("connect [2]: 2 passed, 0 failed");
  const directory = dirname(String(spawn.mock.calls[0]?.[1]?.at(-1)));
  expect(basename(directory)).toMatch(/^db-test-repeat-/u);
  expect(existsSync(directory)).toBe(false);
});

test("exits unsuccessfully when a suite fails without a failed assertion", () => {
  run(1, ["did not run", "pending"]);
  main([file, "1"]);
  expect(process.exitCode).toBe(1);
  expect(console.log).toHaveBeenCalledWith("did not run: 0 passed, 0 failed");
});

test.each([
  [],
  [{ name: resolve("scripts/other.test.ts"), assertionResults: [] }],
  [{ name: resolve(file), assertionResults: [] }, { name: resolve("scripts/other.test.ts") }],
])("rejects a report that does not contain exactly the selected file", (...files) => {
  reportFrom(0, files);
  main([file, "1"]);
  expect(process.exitCode).toBe(2);
  expect(console.error).toHaveBeenCalledWith(
    expect.objectContaining({
      message: `Expected only ${resolve(file)} in the Vitest report for run 1.`,
    }),
  );
});

test("reads process argv by default", () => {
  const argv = process.argv;
  try {
    process.argv = ["node", "scripts/test-repeat.ts", file, "1"];
    run(0, ["connect", "passed"]);
    main();
    expect(process.exitCode).toBe(0);
    expect(console.log).toHaveBeenCalledWith("connect: 1 passed, 0 failed");
  } finally {
    process.argv = argv;
  }
});
