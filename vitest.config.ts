import { globSync, readFileSync } from "node:fs";
import { defineConfig, type ViteUserConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { requireIsolation } from "./scripts/require-isolation.ts";
import { fastestFirst } from "./scripts/stryker-test-order.ts";
import { testEnv } from "./scripts/test-database-url.ts";

// A test file that imports useTestDatabase runs against Postgres, which slows down when several
// worktrees run their own test databases at once (#191).
const usesDatabase = /^(?:import .*|\}) from ".*\/test-database\.test-helper\.ts";$/mu;
// A test that packs the package builds the source, and Stryker's mutated source fails
// isolatedDeclarations, so Stryker's workers skip those tests.
const packs = /^(?:import .*|\}) from ".*\/packed-package\.test-helper\.ts";$/mu;
const underStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;
const read = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");
const testFiles = globSync("{src,scripts}/**/*.test.ts", { cwd: import.meta.dirname }).filter(
  (file) => !(underStryker && packs.test(read(file))),
);
const databaseTests = testFiles.filter((file) => usesDatabase.test(read(file)));

// Node 24's V8 can free a WebAssembly wrapper twice when Workers load .ts files, which kills the
// test process with a SIGSEGV (nodejs/node#66366). Drop the flag once Node 24 has V8's 9b8ca54d5a.
const execArgv = process.versions.node.startsWith("24.") ? ["--no-wasm-code-gc"] : [];

class FastestFirst extends BaseSequencer {
  override sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const entries = files.map((file) => {
      const timing = this.ctx.cache.getTestSpecificationResult(file);
      const group = file.project.config.sequence.groupOrder;
      return timing === undefined ? { file, group } : { file, group, timing };
    });
    return Promise.resolve(fastestFirst(entries));
  }
}

const config: ViteUserConfig = defineConfig({
  plugins: [
    {
      name: "smonn:require-isolation",
      configureVitest({ project }) {
        requireIsolation(project);
      },
    },
  ],
  test: {
    // Always true: script tests rely on it to mock `gh`. `--no-isolate` overrides this line, so the
    // plugin above refuses the run.
    isolate: true,
    env: testEnv(),
    execArgv,
    setupFiles: ["./scripts/strict-throws.test-helper.ts"],
    ...(underStryker ? { sequence: { sequencer: FastestFirst } } : {}),
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "scripts/**/*.ts"],
      exclude: ["**/*.test.ts", "**/*.test-helper.ts"],
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 90 },
    },
    projects: [
      {
        extends: true,
        // Under Stryker's bail a static mutant reruns its related tests until one fails. Unit tests
        // kill most of those mutants in seconds, so they go before the database tests (#605).
        test: {
          name: "unit",
          include: testFiles,
          exclude: databaseTests,
          sequence: { groupOrder: underStryker ? 1 : 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "database",
          include: databaseTests,
          testTimeout: 30_000,
          hookTimeout: 30_000,
          sequence: { groupOrder: underStryker ? 2 : 0 },
        },
      },
    ],
  },
});

export default config;
