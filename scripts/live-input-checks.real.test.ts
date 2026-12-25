/**
 * `realSource` and `realDeps` over a temporary git repository and a fake `gh` first on `PATH`. Every
 * test runs from an empty directory outside any repository, and `TMPDIR` points into the fixture, so
 * a `git` call that loses its `cwd` fails instead of reaching this repository.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { isolateGitEnv } from "../src/dev/cli/git-env.test-helper.ts";
import { realDeps } from "./live-input-checks.ts";
import { prProbes } from "./live-input-repo.ts";
import { runProbe } from "./live-input-probe.ts";
import { realSource, type Source } from "./live-input-source.ts";

vi.mock("node:child_process", (importOriginal) => importOriginal());

const ISSUES = "api --paginate --slurp repos/o/r/issues?state=open&per_page=100";
const BRANCHES = "api --paginate --slurp repos/o/r/branches?per_page=100";
const MERGED =
  "pr list --state merged --base main --limit 100 --json number,title,body,headRefName,mergedAt,mergeCommit";

// Answers each call from `answers.json` by its joined arguments, and logs the call.
const FAKE_GH = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(__dirname + "/calls.log", process.cwd() + "\\t" + args + "\\n");
const answer = JSON.parse(fs.readFileSync(__dirname + "/answers.json", "utf8"))[args];
if (answer === undefined) {
  console.error("fake gh: unexpected " + args);
  process.exit(1);
}
process.stdout.write(answer);
`;

let root: string;
let repo: string;
let temp: string;
let bin: string;
let start: string;

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

function commit(content: string): string {
  writeFileSync(join(repo, "version.txt"), content);
  git("add", "-A");
  git("commit", "--quiet", "-m", content);
  return git("rev-parse", "HEAD");
}

const answer = (answers: Record<string, string>): void => {
  writeFileSync(join(bin, "answers.json"), JSON.stringify(answers));
};

const calls = (): string[] => readFileSync(join(bin, "calls.log"), "utf8").trimEnd().split("\n");

const source = (): Source => realSource({ GITHUB_REPOSITORY: "o/r" }, repo);

const worktrees = (): string[] => git("worktree", "list", "--porcelain").match(/^worktree .+$/gmu)!;

beforeEach(() => {
  isolateGitEnv();
  start = process.cwd();
  root = realpathSync(mkdtempSync(join(tmpdir(), "live-input-real-")));
  [repo, temp, bin] = [join(root, "repo"), join(root, "tmp"), join(root, "bin")];
  for (const dir of [repo, temp, bin, join(root, "elsewhere")]) mkdirSync(dir);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  answer({});
  vi.stubEnv("PATH", `${bin}:${process.env["PATH"]}`);
  vi.stubEnv("TMPDIR", temp);
  // If the fake cannot start, the lookup falls through to the real gh, which then has no login.
  vi.stubEnv("GH_CONFIG_DIR", temp);
  vi.stubEnv("GH_TOKEN", undefined);
  vi.stubEnv("GITHUB_TOKEN", undefined);
  git("init", "--quiet", "--initial-branch=main");
  process.chdir(join(root, "elsewhere"));
});

afterEach(() => {
  process.chdir(start);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("realSource", () => {
  test.each([{}, { GITHUB_REPOSITORY: "" }])("refuses the env %j", (env) => {
    expect(() => realSource(env, repo)).toThrow("Set GITHUB_REPOSITORY");
  });

  test("runs gh in its directory and returns output far over the default buffer", () => {
    const large = "x".repeat(3 * 1024 * 1024);
    answer({ "api big": large });
    const real = source();
    expect(real.repo).toBe("o/r");
    expect(real.gh(["api", "big"])).toBe(large);
    expect(calls()).toEqual([`${repo}\tapi big`]);
  });

  test("lists the open issues of every page without the pull requests, reading once", () => {
    const first = { number: 1, title: "One", labels: [] };
    const second = { number: 3, title: "Three" };
    answer({ [ISSUES]: JSON.stringify([[first, { number: 2, pull_request: {} }], [second]]) });
    const real = source();
    expect(real.issues()).toEqual([
      { number: 1, title: "One", raw: first },
      { number: 3, title: "Three", raw: second },
    ]);
    real.issues();
    expect(calls()).toHaveLength(1);
  });

  test.each([
    ["no JSON", /^gh api repos\/o\/r\/issues\?state=open&per_page=100: invalid JSON/u],
    ["{}", /^repos\/o\/r\/issues\?state=open&per_page=100: expected array/u],
    ["[[1]]", /^\$: expected object, got number/u],
    ['[[{"pull_request":1}]]', /^\$\.pull_request: expected object, got number/u],
    ['[[{"title":"t"}]]', /^\$\.number: expected number, got undefined/u],
    ['[[{"number":1}]]', /^\$\.title: expected string, got undefined/u],
  ])("names what is wrong in the issue answer %s", (text, message) => {
    answer({ [ISSUES]: text });
    expect(() => source().issues()).toThrow(message);
  });

  test("keeps the 30 pull requests merged last, newest first", () => {
    // Created in ascending number, merged in another order.
    const days = Array.from({ length: 32 }, (_, index) => ((index * 5) % 32) + 1);
    const pulls = days.map((day) => ({
      number: day,
      title: `T${day}`,
      body: `B${day}`,
      headRefName: `feature/${day}`,
      mergedAt: `2026-11-01T00:00:${String(day).padStart(2, "0")}Z`,
      mergeCommit: { oid: `oid-${day}` },
    }));
    answer({ [MERGED]: JSON.stringify(pulls) });
    const real = source();
    const merged = real.mergedPrs();
    expect(merged.map((pr) => pr.number)).toEqual(
      Array.from({ length: 30 }, (_, index) => 32 - index),
    );
    expect(merged[0]).toEqual({
      number: 32,
      title: "T32",
      body: "B32",
      branch: "feature/32",
      mergedAt: "2026-11-01T00:00:32Z",
      oid: "oid-32",
    });
    real.mergedPrs();
    expect(calls()).toHaveLength(1);
  });

  const pull = { number: 1, title: "t", body: "", headRefName: "h", mergedAt: "m" };

  test.each([
    ["no JSON", /^gh pr list: invalid JSON/u],
    ["{}", /^merged pull requests: expected array/u],
    [JSON.stringify([{ ...pull, mergeCommit: null }]), /\.mergeCommit: expected object, got null/u],
    [JSON.stringify([{ ...pull, mergeCommit: {} }]), /\.mergeCommit\.oid: expected string/u],
  ])("names what is wrong in the pull request answer %s", (text, message) => {
    answer({ [MERGED]: text });
    expect(() => source().mergedPrs()).toThrow(message);
  });

  test("lists every branch but the default one, reading once", () => {
    answer({
      "api repos/o/r": '{"default_branch":"trunk"}',
      [BRANCHES]: JSON.stringify([[{ name: "trunk" }, { name: "main" }], [{ name: "feature/a" }]]),
    });
    const real = source();
    expect(real.branches()).toEqual(["main", "feature/a"]);
    real.branches();
    expect(calls()).toHaveLength(2);
  });

  test.each([
    ["no JSON", "[]", /^gh api repos\/o\/r: invalid JSON/u],
    ["[]", "[]", /^\$: expected object, got array/u],
    ["{}", "[]", /^\$\.default_branch: expected string, got undefined/u],
    ['{"default_branch":"main"}', "[[1]]", /^\$: expected object, got number/u],
    ['{"default_branch":"main"}', "[[{}]]", /^\$\.name: expected string, got undefined/u],
  ])("names what is wrong in the answers %s and %s", (repository, branches, message) => {
    answer({ "api repos/o/r": repository, [BRANCHES]: branches });
    expect(() => source().branches()).toThrow(message);
  });

  test("checks each commit out in one detached worktree, leaving the repository's own HEAD", () => {
    const first = commit("first");
    const second = commit("second");
    const real = source();
    const dir = real.checkoutAt(first);
    expect(basename(dir)).toMatch(/^live-input-worktree-/u);
    expect(readFileSync(join(dir, "version.txt"), "utf8")).toBe("first");
    expect(real.checkoutAt(second)).toBe(dir);
    expect(readFileSync(join(dir, "version.txt"), "utf8")).toBe("second");
    expect(git("symbolic-ref", "HEAD")).toBe("refs/heads/main");
    expect(worktrees()).toHaveLength(2);
  });

  test("close removes the directories it made and unregisters the worktree", () => {
    const real = source();
    const dir = real.checkoutAt(commit("first"));
    const scratch = real.scratch();
    expect(basename(scratch)).toMatch(/^live-input-checks-/u);
    expect(real.scratch()).toBe(scratch);
    writeFileSync(join(scratch, "payload.json"), "{}");
    real.close();
    expect([existsSync(dir), existsSync(scratch)]).toEqual([false, false]);
    expect(readdirSync(temp)).toEqual([]);
    expect(worktrees()).toEqual([`worktree ${repo}`]);
  });

  test("close passes over a directory that is already gone", () => {
    const real = source();
    rmSync(real.scratch(), { recursive: true });
    expect(() => {
      real.close();
    }).not.toThrow();
  });
});

describe("realDeps", () => {
  test("runs git in the working directory and returns its output", () => {
    commit("first");
    process.chdir(repo);
    expect(realDeps({}).git(["log", "--format=%s"])).toBe("first\n");
  });

  test("builds its source from the env", () => {
    expect(realDeps({ GITHUB_REPOSITORY: "o/r" }).source().repo).toBe("o/r");
  });

  test.each([{}, { GITHUB_STEP_SUMMARY: "" }])("writes to stdout with the env %j", (env) => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    realDeps(env).write("text\n");
    expect(write).toHaveBeenCalledExactlyOnceWith("text\n");
  });

  test("appends to the step summary file, not stdout", () => {
    const path = join(root, "summary.md");
    writeFileSync(path, "before\n");
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    realDeps({ GITHUB_STEP_SUMMARY: path }).write("after\n");
    expect(readFileSync(path, "utf8")).toBe("before\nafter\n");
    expect(write).not.toHaveBeenCalled();
  });
});

test("check:pr reads the merge commit's own diff from its checkout by default", () => {
  commit("first");
  const merged = {
    number: 1,
    title: "chore(tooling): tidy",
    body: "",
    headRefName: "chore/tidy",
    mergedAt: "2026-11-01T00:00:00Z",
    mergeCommit: { oid: commit("second") },
  };
  answer({ [MERGED]: JSON.stringify([merged]) });
  const real = source();
  expect(prProbes(real).map((probe) => runProbe(probe))).toMatchObject([
    { outcome: "passed", lines: [] },
  ]);
  real.close();
});
