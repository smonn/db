/**
 * `smonn/temp-folder-cleanup`, a rule of `lint-plugin.ts` in its own file to keep each file's fta
 * score low: a test file or helper that imports `mkdtemp` or `mkdtempSync` also imports `rm` or
 * `rmSync`. Folders that tests leave behind pile up in the system temp folder (#1003).
 *
 * It sees only named imports, and can't tell whether the delete runs or covers every folder.
 */
import type { RuleTester } from "oxlint/plugins-dev";
import { isIdentifier } from "./lint-ast.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Context = Parameters<Extract<Rule, { create: unknown }>["create"]>[0];
type Node = Parameters<Context["sourceCode"]["getScope"]>[0];
type Import = Extract<Node, { type: "ImportDeclaration" }>;

const FILE_SYSTEM = new Set(["fs", "fs/promises", "node:fs", "node:fs/promises"]);
const CREATES = new Set(["mkdtemp", "mkdtempSync"]);
const REMOVES = new Set(["rm", "rmSync"]);

/** The specifiers of `node` that import one of `names`, under any alias. */
function importsOf(node: Import, names: Set<string>): Node[] {
  return node.specifiers.filter(
    (specifier) =>
      specifier.type === "ImportSpecifier" &&
      isIdentifier(specifier.imported, (name) => names.has(name)),
  );
}

export const tempFolderCleanupRule: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Delete the temp folders a test creates" },
  },
  create(context) {
    const creates: Node[] = [];
    const removes: Node[] = [];
    return {
      ImportDeclaration(node) {
        if (!FILE_SYSTEM.has(node.source.value)) return;
        creates.push(...importsOf(node, CREATES));
        removes.push(...importsOf(node, REMOVES));
      },
      "Program:exit"() {
        if (removes.length > 0) return;
        for (const node of creates) {
          context.report({
            node,
            message:
              "Delete the temp folder with rm or rmSync in afterEach, afterAll, or onTestFinished: each test run otherwise leaves it in the system temp folder",
          });
        }
      },
    };
  },
};
