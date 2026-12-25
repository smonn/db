import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { main } from "./check-readme-examples.ts";

vi.mock("../tsdown.config.ts", () => ({ default: {} }));

const dir = mkdtempSync(join(tmpdir(), "check-readme-examples-entry-"));

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test("typechecks the README when tsdown.config.ts names no entry map", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  writeFileSync(join(dir, "README.md"), "```ts file=a.ts\nexport {};\n```\n");
  main([join(dir, "README.md")], join(import.meta.dirname, ".."));
  expect(errors).not.toHaveBeenCalled();
});
