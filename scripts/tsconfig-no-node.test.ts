import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

// Runs the real tsc against temp files; nothing here reaches gh or git.
vi.mock("node:child_process", (importOriginal) => importOriginal());

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Compiles one file under tsconfig.no-node.json's options (ADR-0009: no Node globals outside
// adapters/ and dev/cli), swapping only the file list.
function typecheck(source: string): { status: number | null; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "no-node-"));
  dirs.push(dir);
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "probe.ts"), source);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: resolve("tsconfig.no-node.json"),
      include: ["probe.ts"],
      exclude: [],
    }),
  );
  const { status, stdout } = spawnSync("pnpm", ["exec", "tsc", "-p", join(dir, "tsconfig.json")], {
    encoding: "utf8",
  });
  return { status, output: stdout };
}

describe("tsconfig.no-node.json (ADR-0009)", () => {
  test("accepts code that uses no Node global", () => {
    expect(typecheck("export const a: number = 1;\n").status).toBe(0);
  });

  test.each([
    ["globalThis.process", "export const a: unknown = globalThis.process;"],
    ["global", "export const a: unknown = global;"],
    ["__filename", "export const a: string = __filename;"],
    ["setImmediate", "export const a: unknown = setImmediate;"],
    ["process", "export const a: unknown = process;"],
  ])("rejects %s", (_name, source) => {
    const { status, output } = typecheck(`${source}\n`);
    expect(status).not.toBe(0);
    expect(output).toContain("probe.ts");
  });
});
