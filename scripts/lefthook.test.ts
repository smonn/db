import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateGitEnv } from "../src/dev/cli/git-env.test-helper.ts";
import { localLefthook, main } from "./lefthook.ts";

// Real git and the real `lefthook install` in a temp repo; any other command is refused.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const guarded = (...[command, args, options]: Parameters<typeof actual.spawnSync>): unknown => {
    if (command !== "/usr/bin/git" && !command.startsWith(realpathSync(tmpdir())))
      throw new Error(`Only git and a temp Lefthook may run here, not ${command}`);
    return actual.spawnSync(command, args, options);
  };
  return { ...actual, spawnSync: guarded };
});

const repo = join(import.meta.dirname, "..");
const load: (id: string) => { getExePath: () => string } = createRequire(import.meta.url);
const realBinary = load("lefthook/get-exe").getExePath();
const platformPackage = `lefthook-${process.platform}-${process.arch}`;

const stub = (label: string): string => `#!/bin/sh\necho "ran ${label}"\n`;
const executable = (file: string, content: string): void => {
  rmSync(file, { force: true });
  writeFileSync(file, content, { mode: 0o755 });
};

let root: string;
let primary: string;
let linked: string;

const binaryIn = (checkout: string): string =>
  join(checkout, "node_modules/.pnpm/node_modules", platformPackage, "bin/lefthook");

/** Lefthook as pnpm lays it out: the platform binary resolves only from the package's real folder. */
function addDependencies(checkout: string, label: string): void {
  const modules = join(checkout, "node_modules/.pnpm/node_modules");
  mkdirSync(join(modules, "lefthook/bin"), { recursive: true });
  mkdirSync(join(modules, platformPackage, "bin"), { recursive: true });
  for (const file of ["package.json", "get-exe.js", "bin/index.js"])
    copyFileSync(join(repo, "node_modules/lefthook", file), join(modules, "lefthook", file));
  symlinkSync(".pnpm/node_modules/lefthook", join(checkout, "node_modules/lefthook"));
  executable(binaryIn(checkout), stub(label));
}

function run(cwd: string, command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  const output = `${result.stdout}${result.stderr}`;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${output}`);
  return output;
}

// By its full path, so a test can leave every program off the PATH.
const git = (cwd: string, ...args: string[]): string => run(cwd, "/usr/bin/git", args);

/** Runs `lefthook install` from `checkout`, which writes that checkout's binary path into the hooks. */
function installHooks(checkout: string, label: string): void {
  rmSync(binaryIn(checkout));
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

beforeEach(() => {
  isolateGitEnv();
  root = realpathSync(mkdtempSync(join(tmpdir(), "lefthook-")));
  primary = join(root, "primary");
  linked = join(root, "linked");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "home"));
  symlinkSync(process.execPath, join(root, "bin/node"));
  vi.stubEnv("PATH", `${join(root, "bin")}:/usr/bin:/bin`);
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("LEFTHOOK", undefined);
  vi.stubEnv("LEFTHOOK_BIN", undefined);
  // The package manager's shims export it, and it would resolve this repo's own Lefthook.
  vi.stubEnv("NODE_PATH", undefined);

  git(root, "init", "--quiet", "--bare", "remote");
  git(root, "init", "--quiet", "primary");
  mkdirSync(join(primary, "scripts"));
  copyFileSync(join(repo, ".lefthookrc"), join(primary, ".lefthookrc"));
  copyFileSync(join(repo, "scripts/lefthook.ts"), join(primary, "scripts/lefthook.ts"));
  // The repo's own `rc` line with stand-in jobs.
  const rc = /^rc: .*$/mu.exec(readFileSync(join(repo, "lefthook.yml"), "utf8"))?.[0] ?? "";
  const jobs = "pre-commit:\n  jobs:\n    - run: 'true'\npre-push:\n  jobs:\n    - run: 'true'\n";
  writeFileSync(join(primary, "lefthook.yml"), `${rc}\n${jobs}`);
  writeFileSync(join(primary, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(primary, ".gitignore"), "node_modules\n");
  git(primary, "add", "-A");
  git(primary, "commit", "--quiet", "-m", "init");
  git(primary, "worktree", "add", "--quiet", "-b", "side", linked);
  addDependencies(primary, "primary");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the shared hooks after an install in a linked worktree", () => {
  beforeEach(() => {
    addDependencies(linked, "linked");
    installHooks(primary, "primary");
    installHooks(linked, "linked");
  });

  test("run each checkout's own Lefthook, before and after the worktree is removed", () => {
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

describe("a checkout without its own Lefthook", () => {
  beforeEach(() => {
    installHooks(primary, "primary");
  });

  test("runs the path written into the hooks, or a Lefthook on PATH before it", () => {
    expect(hooks(linked)).toEqual(both("primary"));

    executable(join(root, "bin/lefthook"), stub("path"));
    expect(hooks(linked)).toEqual(both("path"));
    expect(hooks(primary)).toEqual(both("primary"));
  });

  test("falls back the same way when its platform binary is missing", () => {
    addDependencies(linked, "linked");
    rmSync(binaryIn(linked));

    expect(hooks(linked)).toEqual(both("primary"));
  });
});

test("without node on PATH the hooks run the path written into them", () => {
  addDependencies(linked, "linked");
  installHooks(linked, "linked");
  vi.stubEnv("PATH", join(root, "home"));

  expect(hooks(primary)).toEqual(both("linked"));
});

/** What the script prints for `checkout`, by default its own. */
function printed(checkout?: string): unknown[][] {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  main(checkout);
  return log.mock.calls;
}

describe("localLefthook", () => {
  test("finds the checkout's platform binary, and main prints it", () => {
    expect(localLefthook(primary)).toBe(binaryIn(primary));
    expect(printed(primary)).toEqual([[binaryIn(primary)]]);
  });

  test("main looks in the checkout the script is in", () => {
    expect(printed()).toEqual([[realBinary]]);
  });

  test("finds none in a checkout without dependencies, and main prints nothing", () => {
    expect(localLefthook(linked)).toBeUndefined();
    expect(printed(linked)).toEqual([]);
  });
});
