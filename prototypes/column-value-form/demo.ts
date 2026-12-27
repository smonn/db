// PROTOTYPE, never merged. Every cell through today's code and through each variant.
import { identifier } from "../../src/runtime/sql/index.ts";
import { from } from "../../src/runtime/query/index.ts";
import { caller as byKind } from "./a-by-kind/caller.ts";
import { caller as byRule } from "./b-by-rule/caller.ts";
import { probes, show, withBench } from "./harness.ts";
import { kinds, offered, tables, uses, type Kind, type Use } from "./kinds.ts";
import { failing, printCounts, printFailures, runAll, type Result } from "./report.ts";
import { through, today, type Build, type Input } from "./statements.ts";

const callers = { "a-by-kind": byKind, "b-by-rule": byRule } as const;
const names = ["a-by-kind", "b-by-rule"] as const;

function rendered(build: Build, kind: Kind, use: Use, input: Input): string {
  try {
    const { text, params } = build(kind, use, input).toSql();
    return `${text}  ${show(params)}`;
  } catch (error) {
    const { message, cause } = error as Error;
    return `throws: ${message}${cause instanceof Error ? ` <- ${cause.message}` : ""}`;
  }
}

/** Prints the first input of a cell whose statement a variant renders differently from today. */
function compare(kind: Kind, use: Use, inputs: readonly Input[]): number {
  let cells = 0;
  for (const name of names) {
    const build = through(callers[name]);
    const input = inputs.find(
      (one) => rendered(build, kind, use, one) !== rendered(today, kind, use, one),
    );
    if (input === undefined) continue;
    cells += 1;
    console.log(
      `- ${kind.key} ${use}, ${name}, operand ${show(input.operand)}\n  today    ${rendered(today, kind, use, input)}\n  variant  ${rendered(build, kind, use, input)}`,
    );
  }
  return cells;
}

console.log("## Cells whose statement differs from today's\n");
let [compared, differing] = [0, 0];
for (const kind of kinds) {
  for (const use of uses) {
    if (!offered(kind, use)) continue;
    const inputs = probes(kind, use).map(({ input }) => input);
    compared += inputs.length;
    differing += compare(kind, use, inputs);
  }
}
console.log(`\n${compared} statements rendered three ways; ${differing} variant cells differ`);

console.log("\n## Every pair of kinds as column operands: accepted or refused as today\n");
type LooseFrom = {
  where(pick: (refs: Record<string, { eq(other: unknown): unknown }>) => unknown): unknown;
};
const accepted = (build: (left: Kind, right: Kind) => unknown): boolean[] =>
  kinds.flatMap((left) =>
    kinds.map((right) => {
      try {
        build(left, right);
        return true;
      } catch {
        return false;
      }
    }),
  );
const source = (key: string) => ({ table: tables.t, key, alias: "t" });
const now = accepted((left, right) =>
  (from(tables.t) as unknown as LooseFrom).where((r) => r[left.key]!.eq(r[right.key])),
);
for (const name of names) {
  const then = accepted((left, right) =>
    callers[name].compareColumns(
      source(left.key),
      identifier("a"),
      "=",
      source(right.key),
      identifier("b"),
    ),
  );
  const wrong = now.filter((verdict, index) => verdict !== then[index]).length;
  console.log(
    `- ${name}: ${now.length} pairs, ${now.filter(Boolean).length} accepted today, ${wrong} verdicts differ`,
  );
}

console.log("\n## Operands the types refuse, which plain JavaScript can still pass\n");
const misused = new Map<string, { kinds: string[]; example: string }>();
for (const kind of kinds) {
  const bigint = kind.key.includes("Codec") ? { box: 5n } : 5n;
  for (const operand of [undefined, null, bigint]) {
    for (const use of ["insert", "eq", "in", "includes"] as const) {
      // `clauses.ts` drops an undefined key before the module sees it.
      if (!offered(kind, use) || (use === "insert" && operand === undefined)) continue;
      const input = { id: 1, operand: use === "in" ? [operand] : operand };
      const old = rendered(today, kind, use, input);
      for (const name of names) {
        const then = rendered(through(callers[name]), kind, use, input);
        if (then === old) continue;
        const label = `${use}(${show(input.operand)}), ${name}`;
        const entry = misused.get(label) ?? {
          kinds: [],
          example: `  today    ${old}\n  variant  ${then}`,
        };
        entry.kinds.push(kind.key);
        misused.set(label, entry);
      }
    }
  }
}
for (const [label, { kinds: keys, example }] of misused) {
  console.log(`- ${label}: ${keys.join(" ")}\n${example}`);
}

// Each builder gets a scratch database of its own, so the three run at the same time.
const run = async (build: Build): Promise<Result[]> => {
  let results: Result[] = [];
  await withBench(async (bench) => {
    results = await runAll(bench, build);
  });
  return results;
};
const [old, ...variants] = await Promise.all([
  run(today),
  run(through(byKind)),
  run(through(byRule)),
]);
const cells = new Set(failing(old).map(({ kind, use }) => `${kind.key} ${use}`));
for (const [index, name] of names.entries()) {
  const results = variants[index] ?? [];
  console.log(`\n## ${name} on Postgres: the cells that fail today\n`);
  for (const { kind, use, cell } of results) {
    if (!cells.has(`${kind.key} ${use}`) || cell.status === "not offered") continue;
    const note = `${kind.forged ? " (forged)" : ""}${cell.inherent ? " (json has no such operator)" : ""}`;
    console.log(
      `- ${kind.key} ${use}: ${cell.status}${note}\n  ${cell.text}  ${show(cell.params)}`,
    );
  }
  console.log(`\n## ${name} on Postgres: every cell\n`);
  printFailures(results.filter(({ kind }) => !kind.forged));
  printCounts(results);
}
