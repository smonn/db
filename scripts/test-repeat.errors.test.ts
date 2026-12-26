import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { main } from "./test-repeat.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn<typeof spawnSync>() }));

const file = "scripts/test-repeat.errors.test.ts";
const spawn = vi.mocked(spawnSync);
const child: SpawnSyncReturns<string> = {
  pid: 0,
  output: [],
  stdout: "",
  stderr: "",
  status: null,
  signal: null,
};

beforeEach(() => {
  spawn.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

function expectFailure(message: string): void {
  expect(process.exitCode).toBe(2);
  expect(console.error).toHaveBeenCalledWith(expect.objectContaining({ message }));
}

test.each([[], ["", "1"], [file], [file, "0"], [file, "1.5"], [file, "2", "extra"]])(
  "reports invalid usage for arguments %j",
  (...args) => {
    main(args);
    expectFailure(
      "Usage: node scripts/test-repeat.ts <test-file> <positive-run-count> [--coverage]",
    );
    expect(spawn).not.toHaveBeenCalled();
  },
);

test.each([
  { result: { ...child, signal: "SIGTERM" as const }, reason: "SIGTERM" },
  { result: { ...child, status: 2 }, reason: "2" },
])("reports an interrupted Vitest run ($reason)", ({ result, reason }) => {
  spawn.mockReturnValueOnce(result);
  main([file, "1"]);
  expect(process.exitCode).toBe(2);
  expect(console.error).toHaveBeenCalledWith(
    expect.objectContaining({ message: `Vitest stopped in run 1 (${reason}).` }),
  );
});

test("rejects a directory before launching Vitest", () => {
  main(["scripts", "1"]);
  expectFailure("Expected a test file at scripts.");
  expect(spawn).not.toHaveBeenCalled();
});

test("reports a launch error and cleans up after it", () => {
  const error = new Error("pnpm is unavailable");
  spawn.mockReturnValueOnce({ ...child, error });
  main([file, "1"]);
  expect(process.exitCode).toBe(2);
  expect(console.error).toHaveBeenCalledWith(error);
  const report = String(spawn.mock.calls[0]?.[1]?.at(-1));
  expect(existsSync(dirname(report))).toBe(false);
});
