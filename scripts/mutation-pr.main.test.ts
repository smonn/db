import { afterEach, expect, test, vi } from "vitest";
import { type Deps, header, main } from "./mutation-pr.ts";

const diff = [
  "diff --git a/src/a.ts b/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1,2 @@",
  "diff --git a/README.md b/README.md",
  "+++ b/README.md",
  "@@ -1 +1 @@",
].join("\n");

const mutant = (line: number, status: string, isStatic = false) => ({
  mutatorName: "StringLiteral",
  status,
  static: isStatic,
  location: { start: { line } },
});

const reportOf = (...mutants: ReturnType<typeof mutant>[]) => ({
  files: { "src/a.ts": { source: "x", mutants } },
});

function deps(overrides: Partial<Deps> = {}): Deps & { written: string[] } {
  const written: string[] = [];
  const clock = [1000, 4000];
  return {
    git: vi.fn<Deps["git"]>(() => diff),
    mutable: () => ["src/a.ts", "src/b.ts"],
    source: () => "x",
    stryker: vi.fn<Deps["stryker"]>(),
    report: () => reportOf(mutant(1, "Survived"), mutant(2, "Ignored", true)),
    log: () => "Instrumented 1 source file(s) with 0 mutant(s)",
    now: () => clock.shift() ?? 0,
    write: (text) => {
      written.push(text);
    },
    ...overrides,
    written,
  };
}

afterEach(() => {
  process.exitCode = undefined;
});

test("says no mutable line changed, and runs no Stryker", () => {
  const d = deps({ git: () => "+++ b/README.md\n@@ -1 +1 @@" });
  main({}, d);
  expect(d.written).toEqual(["No mutable lines changed.\n"]);
  expect(d.stryker).not.toHaveBeenCalled();
  expect(process.exitCode).toBeUndefined();
});

test("runs no Stryker for a file that only lost lines", () => {
  const d = deps({ git: () => "+++ b/src/a.ts\n@@ -5,3 +4,0 @@" });
  main({}, d);
  expect(d.written).toEqual(["No mutable lines changed.\n"]);
  expect(d.stryker).not.toHaveBeenCalled();
});

test("mutates the changed lines, and fails on a survivor", () => {
  const d = deps();
  main({}, d);
  expect(d.stryker).toHaveBeenCalledExactlyOnceWith(["src/a.ts:1-2"]);
  const text = d.written.join("");
  expect(text).toContain("### Survivors on lines this PR changed (1)");
  expect(text).toContain("| `src/a.ts` | 1 |");
  expect(text).toContain("every related test for each: 1");
  expect(text).toContain("Run time: 3s");
  expect(process.exitCode).toBe(1);
});

test("passes when no mutant survives", () => {
  const d = deps({ report: () => reportOf(mutant(1, "Killed")) });
  main({}, d);
  expect(d.written.join("")).toContain("No mutant survives.");
  expect(process.exitCode).toBeUndefined();
});

test("passes a static survivor, which only the weekly run can judge", () => {
  const d = deps({ report: () => reportOf(mutant(1, "Survived", true)) });
  main({}, d);
  expect(d.written.join("")).toContain("every related test for each: 1");
  expect(process.exitCode).toBeUndefined();
});

test("fails when no test imports the changed files, so Stryker tested no mutant", () => {
  const d = deps({
    report: () => {},
    log: () => "Instrumented 1 source file(s) with 10 mutant(s)",
  });
  main({}, d);
  expect(d.written.at(-1)).toBe(
    "\nNo test imports the changed files, so no mutant was tested. Add a test.\n",
  );
  expect(process.exitCode).toBe(1);
});

test("also mutates the line below a disable the PR changed", () => {
  const source = "// Stryker expect next-line StringLiteral: 1 survivor: reason\nx";
  const d = deps({ git: () => "+++ b/src/a.ts\n@@ -1 +1 @@", source: () => source });
  main({}, d);
  expect(d.stryker).toHaveBeenCalledExactlyOnceWith(["src/a.ts:1-2"]);
});

test("passes and says so when the changed lines hold no mutants, so Stryker wrote no report", () => {
  const d = deps({ report: () => {} });
  main({}, d);
  const text = d.written.join("");
  expect(text).toContain("Skipped: the changed lines hold no mutants. Run time: 3s");
  expect(text).not.toContain("No mutant survives.");
  expect(process.exitCode).toBeUndefined();
});

test("diffs HEAD^1 against HEAD unless PR_DIFF_BASE says otherwise", () => {
  const d = deps();
  main({}, d);
  expect(d.git).toHaveBeenCalledExactlyOnceWith([
    "-c",
    "core.quotepath=off",
    "diff",
    "--unified=0",
    "--no-color",
    "HEAD^1",
    "HEAD",
  ]);
  const other = deps();
  main({ PR_DIFF_BASE: "abc123" }, other);
  expect(other.git).toHaveBeenCalledExactlyOnceWith([
    "-c",
    "core.quotepath=off",
    "diff",
    "--unified=0",
    "--no-color",
    "abc123",
    "HEAD",
  ]);
});

test("writes the header before Stryker starts, so a job timeout still shows the files", () => {
  const seen: string[][] = [];
  const d = deps({
    stryker: () => {
      seen.push([...d.written]);
    },
  });
  main({}, d);
  expect(seen).toEqual([[header(["src/a.ts"])]]);
});

test("lets a Stryker failure through, after writing how long it ran", () => {
  const d = deps({
    stryker: () => {
      throw new Error("stryker failed");
    },
  });
  expect(() => {
    main({}, d);
  }).toThrow("stryker failed");
  expect(d.written).toEqual([header(["src/a.ts"]), "\nStryker failed after 3s.\n"]);
});
