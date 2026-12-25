import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OnInterrupt } from "../src/dev/shadow/index.ts";
import { checkDisables } from "./mutation-disables.ts";
import { marked, mutant, reportOf } from "./mutation-disables.test-helper.ts";

const disabled = "// Stryker disable next-line StringLiteral: 1 survivor: never shown\nf('x');\n";

// Stands in for node_modules/.bin/stryker. It writes only beside `prepared.json`, so a run from
// another directory fails instead of overwriting that directory's report.
const fakeStryker = `#!/bin/sh
test -f prepared.json || exit 9
echo "$*" > args.log
echo "fake stdout"
echo "fake stderr" >&2
test ! -e fail.txt || exit 1
mkdir -p reports/mutation
cp prepared.json reports/mutation/mutation.json
`;

const noInterrupt: OnInterrupt = () => () => {};

let dir: string;
const write = (file: string, text: string): void => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mutation-disables-stryker-"));
  write("node_modules/.bin/stryker", fakeStryker);
  chmodSync(join(dir, "node_modules/.bin/stryker"), 0o755);
  const mutants = [mutant("StringLiteral", "Survived")];
  write("prepared.json", reportOf({ "a.ts": { source: marked, mutants } }));
  write("a.ts", disabled);
  write("b.ts", disabled);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("checkDisables with the installed Stryker", () => {
  test("runs it on the files from their directory and passes its output on", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await checkDisables(["a.ts", "b.ts"], dir, undefined, noInterrupt);

    expect(readFileSync(join(dir, "args.log"), "utf8")).toBe("run --mutate a.ts,b.ts\n");
    expect(stdout).toHaveBeenCalledWith("fake stdout\n");
    expect(stderr).toHaveBeenCalledWith("fake stderr\n");
    expect(log).toHaveBeenCalledWith("a.ts:1 states 1, survivors 1 (StringLiteral 1): matches");
  });

  test("names the directory when it fails, and keeps the cause", async () => {
    write("fail.txt", "");
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(checkDisables(["a.ts"], dir, undefined, noInterrupt)).rejects.toMatchObject({
      message: `Stryker failed in ${dir}`,
      cause: { code: 1 },
    });
  });
});
