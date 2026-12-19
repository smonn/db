/**
 * Enforces the import rules between `src/` modules, and from `scripts/` into `src/`, with
 * dependency-cruiser and exits 1 on any violation. Also exits 1 when it scans no `src/` modules, so
 * a broken parser or path can't pass silently.
 *
 * Run from the repo root with `pnpm check:imports`; CI runs it in the Lint job.
 */
import { realpathSync } from "node:fs";
import { cruise } from "dependency-cruiser";
import type { DependencyType, IForbiddenRuleType } from "dependency-cruiser";

export type Problem = {
  from: string;
  to: string;
  rule: string;
};

const NPM: DependencyType[] = [
  "npm",
  "npm-dev",
  "npm-optional",
  "npm-peer",
  "npm-bundled",
  "npm-no-pkg",
  "npm-unknown",
];
const TEST_ONLY = String.raw`\.test(-helper)?\.ts$`;
const TEST_PACKAGES = "(^|/)node_modules/(vitest|fast-check)/";
// Integration tests in every group need a real database, and property tests replay through FC_SEED.
// no-test-imports keeps both out of non-test code.
const TEST_HELPERS = String.raw`^src/adapters/postgres-js/(test-database|fast-check-replay)\.test-helper\.ts$`;

export const importRules: IForbiddenRuleType[] = [
  {
    name: "runtime-stays-in-runtime",
    comment: "runtime/ imports nothing outside runtime/ but the test database and replay helpers.",
    severity: "error",
    from: { path: "^src/runtime/" },
    to: { path: "^src/", pathNot: ["^src/runtime/", TEST_HELPERS] },
  },
  {
    name: "runtime-no-npm",
    comment: "runtime/ imports no npm packages.",
    severity: "error",
    from: { path: "^src/runtime/" },
    to: { dependencyTypes: NPM, pathNot: TEST_PACKAGES },
  },
  {
    name: "adapter-imports-ports-or-internal",
    comment:
      "An adapter imports only runtime/ports, runtime/internal, its own files, and the test database and replay helpers, never another adapter or dev/.",
    severity: "error",
    from: { path: "^src/adapters/([^/]+)/" },
    to: {
      path: "^src/",
      pathNot: ["^src/runtime/(ports|internal)/", "^src/adapters/$1/", TEST_HELPERS],
    },
  },
  {
    name: "postgres-js-adapter-host-package",
    comment: "adapters/postgres-js imports no npm package but postgres.",
    severity: "error",
    from: { path: "^src/adapters/postgres-js/" },
    to: { dependencyTypes: NPM, pathNot: ["(^|/)node_modules/postgres/", TEST_PACKAGES] },
  },
  {
    name: "adapter-no-npm",
    comment: "Other adapters import no npm packages.",
    severity: "error",
    from: { path: "^src/adapters/", pathNot: "^src/adapters/postgres-js/" },
    to: { dependencyTypes: NPM, pathNot: TEST_PACKAGES },
  },
  {
    name: "dev-no-adapters",
    comment:
      "dev/ never imports adapters/, except dev/cli, the Node composition root, and the test database and replay helpers.",
    severity: "error",
    from: { path: "^src/dev/", pathNot: "^src/dev/cli/" },
    to: { path: "^src/adapters/", pathNot: TEST_HELPERS },
  },
  {
    name: "dev-no-npm",
    comment:
      "dev/ outside dev/cli imports no npm packages (ADR-0006, ADR-0014: the toolchain adds no dependencies).",
    severity: "error",
    from: { path: "^src/dev/", pathNot: "^src/dev/cli/" },
    to: { dependencyTypes: NPM, pathNot: TEST_PACKAGES },
  },
  {
    name: "dev-cli-host-package",
    comment:
      "dev/cli imports no npm package but postgres (ADR-0006, ADR-0014: the toolchain adds no dependencies).",
    severity: "error",
    from: { path: "^src/dev/cli/", pathNot: TEST_ONLY },
    to: { dependencyTypes: NPM, pathNot: ["(^|/)node_modules/postgres/", TEST_PACKAGES] },
  },
  {
    name: "node-builtins-in-host-code",
    comment: "node:* imports appear only in adapters/ and dev/cli.",
    severity: "error",
    from: { path: "^src/", pathNot: "^src/(adapters|dev/cli)/" },
    to: { dependencyTypes: ["core"] },
  },
  {
    name: "cross-module-through-index",
    comment:
      "An import from another module goes through that module's index.ts, except the test database and replay helpers.",
    severity: "error",
    from: { path: "^src/([^/]+)/([^/]+)/" },
    to: {
      path: "^src/[^/]+/[^/]+/",
      pathNot: ["^src/$1/$2/", "^src/[^/]+/[^/]+/index\\.ts$", TEST_HELPERS],
    },
  },
  {
    name: "scripts-import-src-through-index",
    comment:
      "A scripts/ file imports a src/ module only through its index.ts, plus a test helper that no-test-imports keeps to tests.",
    severity: "error",
    from: { path: "^scripts/" },
    to: {
      path: "^src/",
      pathNot: ["^src/[^/]+/[^/]+/index\\.ts$", String.raw`\.test-helper\.ts$`],
    },
  },
  {
    name: "no-group-index-imports",
    comment:
      "A group index such as src/runtime/index.ts is a package entry point, so no src/ file imports it and pulls in the whole group.",
    severity: "error",
    from: { path: "^src/" },
    to: { path: String.raw`^src/[^/]+/index\.ts$` },
  },
  {
    name: "internal-not-reexported",
    comment:
      "runtime/internal holds shared helpers, never public API, so no other module's index.ts imports it.",
    severity: "error",
    from: { path: String.raw`(^|/)index\.ts$`, pathNot: "^src/runtime/internal/" },
    to: { path: "^src/runtime/internal/" },
  },
  {
    name: "no-cycles",
    comment: "No import cycles.",
    severity: "error",
    from: {},
    to: { circular: true },
  },
  {
    name: "no-test-imports",
    comment: "Non-test code never imports *.test.ts files or *.test-helper.ts helpers.",
    severity: "error",
    from: { pathNot: TEST_ONLY },
    to: { path: TEST_ONLY },
  },
  {
    name: "test-packages-in-tests-only",
    comment:
      "Only tests and test helpers import vitest or fast-check, which the npm rules above let through.",
    severity: "error",
    from: { pathNot: TEST_ONLY },
    to: { path: TEST_PACKAGES },
  },
  {
    name: "no-unresolvable",
    comment: "Every import resolves, so a typo can't slip past the rules above.",
    severity: "error",
    from: {},
    to: { couldNotResolve: true },
  },
];

export async function checkImports(baseDir: string): Promise<Problem[]> {
  const { output } = await cruise(["src", "scripts"], {
    // Through a symlinked baseDir, such as macOS's /var, resolved paths leave src/ and match no rule.
    baseDir: realpathSync(baseDir),
    parser: "swc",
    // Rules judge only src/'s own imports, so the cruise stops at a package's entry.
    doNotFollow: { path: "node_modules" },
    // Without the exports field, a package that has no main file, such as tsdown, does not resolve.
    // With it, the conditions must be Node's, or vitest's `import` entry is missed.
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "node", "default"],
    },
    validate: true,
    ruleSet: { forbidden: importRules },
  });
  if (typeof output === "string")
    throw new TypeError("dependency-cruiser returned a formatted report");
  if (!output.modules.some(({ source }) => source.startsWith("src/"))) {
    return [{ from: "src", to: "src", rule: "scanned 0 modules" }];
  }
  return output.summary.violations.map(({ from, to, rule }) => ({ from, to, rule: rule.name }));
}

export async function main(baseDir: string = process.cwd()): Promise<void> {
  const problems = await checkImports(baseDir);
  for (const { from, to, rule } of problems) console.error(`${from} -> ${to}: ${rule}`);
  if (problems.length > 0) process.exitCode = 1;
}

if (import.meta.main) await main();
