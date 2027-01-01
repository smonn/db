import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isolateGitEnv } from "../src/dev/cli/git-env.test-helper.ts";

// Real git, sh and `lefthook install`; any other command is refused.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const guarded = (...[command, args, options]: Parameters<typeof actual.spawnSync>): unknown => {
    const system = ["/usr/bin/git", "/bin/sh"].includes(command);
    if (!system && !command.startsWith(realpathSync(tmpdir())))
      throw new Error(`Only git, sh and a temp Lefthook may run here, not ${command}`);
    return actual.spawnSync(command, args, options);
  };
  return { ...actual, spawnSync: guarded };
});

const repo = join(import.meta.dirname, "..");
const load: (id: string) => { getExePath: () => string } = createRequire(import.meta.url);
const realBinary = load("lefthook/get-exe").getExePath();

/** Where pnpm links the installed platform's Lefthook binary in `checkout`. */
const binaryIn = (checkout: string): string =>
  join(
    checkout,
    "node_modules/.pnpm/node_modules",
    `lefthook-${process.platform}-${process.arch}`,
    "bin/lefthook",
  );

const stub = (label: string): string => `#!/bin/sh\necho "ran ${label}"\n`;
const executable = (file: string, content: string): void => {
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  writeFileSync(file, content, { mode: 0o755 });
};

function run(cwd: string, command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  const output = `${result.stdout}${result.stderr}`;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${output}`);
  return output;
}

const git = (cwd: string, ...args: string[]): string => run(cwd, "/usr/bin/git", args);

let root: string;
let primary: string;
let linked: string;

/** Runs `lefthook install` from `checkout`, which writes that checkout's binary path into the hooks. */
function installHooks(checkout: string, label: string): void {
  executable(binaryIn(checkout), "");
  copyFileSync(realBinary, binaryIn(checkout));
  run(checkout, binaryIn(checkout), ["install", "--reset-hooks-path"]);
  executable(binaryIn(checkout), stub(label));
}

const ran = (output: string): string[] =>
  [...output.matchAll(/^ran (\S+)$/gmu)].map((match) => String(match[1]));

type Ran = Record<"preCommit" | "prePush", string[]>;

/** The binaries git's two hooks ran in `checkout`. */
function hooks(checkout: string): Ran {
  return {
    preCommit: ran(git(checkout, "commit", "--quiet", "--allow-empty", "-m", "x")),
    prePush: ran(git(checkout, "push", "--quiet", "--force", "../remote", "HEAD:refs/heads/x")),
  };
}

const both = (...labels: string[]): Ran => ({ preCommit: labels, prePush: labels });

const addToPath = (): void => {
  executable(join(root, "bin/lefthook"), stub("path"));
};

beforeEach(() => {
  isolateGitEnv();
  root = realpathSync(mkdtempSync(join(tmpdir(), "lefthook-")));
  primary = join(root, "primary");
  linked = join(root, "linked");
  vi.stubEnv("PATH", `${join(root, "bin")}:/usr/bin:/bin`);
  vi.stubEnv("HOME", root);
  vi.stubEnv("LEFTHOOK", undefined);
  vi.stubEnv("LEFTHOOK_BIN", undefined);

  git(root, "init", "--quiet", "--bare", "remote");
  git(root, "init", "--quiet", "primary");
  copyFileSync(join(repo, ".lefthookrc"), join(primary, ".lefthookrc"));
  copyFileSync(join(repo, ".gitattributes"), join(primary, ".gitattributes"));
  // The repo's own `rc` line with stand-in jobs.
  const rc = /^rc: .*$/mu.exec(readFileSync(join(repo, "lefthook.yml"), "utf8"))?.[0] ?? "";
  const jobs = "pre-commit:\n  jobs:\n    - run: 'true'\npre-push:\n  jobs:\n    - run: 'true'\n";
  writeFileSync(join(primary, "lefthook.yml"), `${rc}\n${jobs}`);
  writeFileSync(join(primary, ".gitignore"), "node_modules\n");
  git(primary, "add", "-A");
  git(primary, "commit", "--quiet", "-m", "init");
  git(primary, "worktree", "add", "--quiet", "-b", "side", linked);
  executable(binaryIn(primary), stub("primary"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("the shared hooks after an install in a linked worktree", () => {
  beforeEach(() => {
    installHooks(primary, "primary");
    installHooks(linked, "linked");
  });

  test("run each checkout's own Lefthook, before and after the worktree is removed", () => {
    addToPath();
    expect(hooks(primary)).toEqual(both("primary"));
    expect(hooks(linked)).toEqual(both("linked"));

    git(primary, "worktree", "remove", "--force", linked);

    expect(hooks(primary)).toEqual(both("primary"));
  });

  test("keep the LEFTHOOK_BIN and LEFTHOOK=0 overrides", () => {
    executable(join(root, "override"), stub("override"));
    vi.stubEnv("LEFTHOOK_BIN", join(root, "override"));
    expect(hooks(primary)).toEqual(both("override"));

    vi.stubEnv("LEFTHOOK", "0");
    expect(hooks(primary)).toEqual(both());
  });
});

test("the shared hooks keep a personal lefthook: key in lefthook-local.yml", () => {
  executable(join(root, "personal"), stub("personal"));
  writeFileSync(join(primary, "lefthook-local.yml"), `lefthook: ${join(root, "personal")}\n`);
  installHooks(primary, "primary");

  expect(hooks(primary)).toEqual(both("personal"));
});

test.each([
  ["without dependencies", (): string => linked],
  ["without its platform binary", (): string => dirname(binaryIn(linked))],
])("a checkout %s runs a Lefthook on PATH, else the path in the hooks", (_name, folder) => {
  installHooks(primary, "primary");
  mkdirSync(folder(), { recursive: true });
  expect(hooks(linked)).toEqual(both("primary"));

  addToPath();
  expect(hooks(linked)).toEqual(both("path"));
});

test(".lefthookrc finds the binary in this repository's own install", () => {
  const found = run(repo, "/bin/sh", ["-c", ". ./.lefthookrc && command -v lefthook"]);

  expect(found.trim()).toBe(binaryIn(repo));
});

test(".lefthookrc keeps LF endings when Git converts the other files to CRLF", () => {
  const converted = join(root, "converted");
  git(primary, "config", "core.autocrlf", "true");
  git(primary, "worktree", "add", "--quiet", "-b", "converted", converted);

  expect(readFileSync(join(converted, "lefthook.yml"), "utf8")).toContain("\r\n");
  expect(readFileSync(join(converted, ".lefthookrc"), "utf8")).not.toContain("\r");
});
