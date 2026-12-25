import { describe, expect, test } from "vitest";
import {
  changedLines,
  formatDuration,
  header,
  linesToMutate,
  mutableChanges,
  mutateRanges,
  setStaticAside,
  summary,
} from "./mutation-pr.ts";
import type { Survivor } from "./mutation-report.ts";

const survivor = (file: string, line: number, extra: Partial<Survivor> = {}): Survivor => ({
  file,
  line,
  mutator: "StringLiteral",
  status: "Survived",
  ...extra,
});

const linesOf = (...hunk: string[]): number[] =>
  linesIn(["+++ b/a.ts", ...hunk].join("\n"), "a.ts");

const linesIn = (diff: string, file: string): number[] => [...(changedLines(diff).get(file) ?? [])];

describe("mutableChanges", () => {
  test("keeps the changed files that Stryker mutates, sorted", () => {
    const mutable = ["src/b.ts", "src/a.ts", "scripts/x.ts"];
    expect(mutableChanges(["src/b.ts", "README.md", "src/a.ts", "src/c.test.ts"], mutable)).toEqual(
      ["src/a.ts", "src/b.ts"],
    );
  });

  test("returns nothing when no changed file is mutable", () => {
    expect(mutableChanges(["README.md"], ["src/a.ts"])).toEqual([]);
  });
});

describe("changedLines", () => {
  test("collects the added lines of each hunk by file", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,0 +2,2 @@ head",
      "+x",
      "+y",
      "@@ -10 +12 @@",
      "-old",
      "+new",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -5,3 +5,0 @@",
      "-gone",
    ].join("\n");
    expect(linesIn(diff, "src/a.ts")).toEqual([2, 3, 12]);
    expect(changedLines(diff).get("src/b.ts")).toEqual(new Set());
  });

  test("reads multi-digit counts in both ranges", () => {
    const diff = ["+++ b/src/a.ts", "@@ -3,12 +20,11 @@"].join("\n");
    expect(linesIn(diff, "src/a.ts")).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  });

  test("reads a header and a hunk only at the start of a line", () => {
    const diff = ["+++ b/src/a.ts", "- +++ b/src/b.ts", "+@@ -1 +99 @@", "@@ -1 +4 @@"].join("\n");
    expect([...changedLines(diff).keys()]).toEqual(["src/a.ts"]);
    expect(linesIn(diff, "src/a.ts")).toEqual([4]);
  });

  test("keeps the hunks after a line that mentions a diff", () => {
    const diff = ["+++ b/src/a.ts", "@@ -1 +1 @@", "+a diff of b", "@@ -4 +4 @@"].join("\n");
    expect(linesIn(diff, "src/a.ts")).toEqual([1, 4]);
  });

  test("adds the line below a removed disable, which the disable excused", () => {
    const disable = "-  // Stryker disable next-line StringLiteral: 1 survivor: reason";
    expect(linesOf("@@ -5 +4,0 @@", disable)).toEqual([5]);
    expect(linesOf("@@ -4,2 +4 @@", "-old", disable, "+new")).toEqual([4, 5]);
    expect(linesOf("@@ -4,2 +4 @@", disable, "-old", "+new")).toEqual([4]);
  });

  test("ignores a deleted file and text before the first file", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-a",
      "-b",
    ].join("\n");
    expect(changedLines(diff).size).toBe(0);
    expect(changedLines("").size).toBe(0);
  });
});

describe("linesToMutate", () => {
  const marker = "// Stryker expect next-line StringLiteral: 1 survivor: reason";
  const source = ["a", marker, "b", "c", marker, "d"].join("\n");

  test("sorts the changed lines and adds the line below a changed disable", () => {
    expect(linesToMutate(new Set([4, 2]), source)).toEqual([2, 3, 4]);
  });

  test("adds nothing for a disable the PR left alone, and repeats no line", () => {
    expect(linesToMutate(new Set([1, 6]), source)).toEqual([1, 6]);
    expect(linesToMutate(new Set([5, 6]), source)).toEqual([5, 6]);
  });

  test("sorts by number, not by text", () => {
    expect(linesToMutate(new Set([10, 9, 100]), "")).toEqual([9, 10, 100]);
  });
});

describe("mutateRanges", () => {
  test("joins neighboring lines, so code that spans them is mutated", () => {
    expect(mutateRanges("src/a.ts", [1, 2, 3, 7, 9, 10])).toEqual([
      "src/a.ts:1-3",
      "src/a.ts:7-7",
      "src/a.ts:9-10",
    ]);
  });

  test("gives no range without lines", () => {
    expect(mutateRanges("src/a.ts", [])).toEqual([]);
  });
});

describe("setStaticAside", () => {
  test("sets aside the static mutants it can't judge, in every file, and keeps the rest", () => {
    const kept = [
      { status: "Killed", static: true },
      { status: "Timeout", static: true },
      { status: "Survived", static: false },
      { status: "NoCoverage" },
    ];
    const aside = [
      { status: "Ignored", static: true },
      { status: "Survived", static: true },
    ];
    const files = {
      "src/a.ts": { source: "x", mutants: [...kept, ...aside] },
      "src/b.ts": { source: "y", mutants: aside.slice(1) },
    };
    expect(setStaticAside({ files })).toEqual({
      judged: {
        files: {
          "src/a.ts": { source: "x", mutants: kept },
          "src/b.ts": { source: "y", mutants: [] },
        },
      },
      skipped: 3,
    });
  });

  test("names the path of a malformed report", () => {
    const missing = { files: { "src/a.ts": {} } };
    expect(() => setStaticAside(missing)).toThrow('$.files["src/a.ts"].mutants');
    expect(() => setStaticAside({ files: { "src/a.ts": 1 } })).toThrow('$.files["src/a.ts"]');
    expect(() => setStaticAside({})).toThrow("$.files");
    expect(() => setStaticAside(null)).toThrow("$: ");
  });
});

describe("formatDuration", () => {
  test.each([
    [0, "0s"],
    [999, "0s"],
    [1000, "1s"],
    [59_999, "59s"],
    [60_000, "1m 0s"],
    [3_723_000, "62m 3s"],
  ])("%i ms is %s", (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe("header", () => {
  test("names the mutated files, so a run that never finishes still shows them", () => {
    expect(header(["src/a.ts", "src/b.ts"])).toBe(
      "## Mutation on changed lines\n\nMutated the changed lines of 2 files: `src/a.ts`, `src/b.ts`\n",
    );
  });

  test("names one file in the singular", () => {
    expect(header(["src/a.ts"])).toContain("changed lines of 1 file:");
  });
});

describe("summary", () => {
  const base = { survivors: [survivor("src/a.ts", 3)], skipped: 2, ms: 61_000 };

  test("lays out the survivors, what to do, the static count and the run time", () => {
    const kept = survivor("src/b.ts", 9, { status: "NoCoverage", expected: 1 });
    expect(summary({ ...base, survivors: [...base.survivors, kept] })).toBe(
      [
        "",
        "### Survivors on lines this PR changed (2)",
        "",
        "| File | Line | Mutator | Status |",
        "| --- | --- | --- | --- |",
        "| `src/a.ts` | 3 | StringLiteral | Survived |",
        "| `src/b.ts` | 9 | StringLiteral | NoCoverage; the disable above expects 1 |",
        "",
        "Add a test that fails on each mutant. See AGENTS.md for one that no test can tell apart.",
        "",
        "Static mutants left to the weekly run, which reruns every related test for each: 2",
        "",
        "Run time: 1m 1s",
        "",
      ].join("\n"),
    );
  });

  test("says nothing survives, and leaves out a static count of zero", () => {
    expect(summary({ ...base, survivors: [], skipped: 0 })).toBe(
      ["", "No mutant survives.", "", "Run time: 1m 1s", ""].join("\n"),
    );
  });

  test("caps the table and counts the rows left out", () => {
    const many = Array.from({ length: 103 }, (_, i) => survivor("src/a.ts", i + 1));
    const lines = summary({ ...base, survivors: many }).split("\n");
    expect(lines.filter((line) => line.startsWith("| `src/a.ts`"))).toHaveLength(100);
    const at = lines.indexOf("3 more not shown.");
    expect(lines.slice(at - 2, at)).toEqual([
      "| `src/a.ts` | 100 | StringLiteral | Survived |",
      "",
    ]);
    expect(summary({ ...base, survivors: many.slice(0, 100) })).not.toContain("more not shown");
  });
});
