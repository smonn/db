// PROTOTYPE, never merged. Today's builder, every kind by every use, on Postgres.
import { isDeepStrictEqual } from "node:util";
import { show, withBench, type Bench } from "./harness.ts";
import { kinds, tables } from "./kinds.ts";
import { printCounts, printFailures, printStatements, printTable, runAll } from "./report.ts";
import { from, type Predicate, type Query } from "../../src/runtime/query/index.ts";

type Ref = { eq(other: unknown): Predicate };
type Loose = {
  where(pick: (refs: Record<string, Ref>) => Predicate): {
    select(pick: (refs: Record<string, Ref>) => object): Query<unknown>;
  };
};

/** Columns of two kinds in one SQL class, which the types let `eq` compare. */
async function pairs(bench: Bench): Promise<void> {
  const plain = kinds.filter(({ key }) => !key.includes("Codec"));
  const tally = new Map<string, string[]>();
  for (const left of plain) {
    for (const right of plain) {
      if (left.key === right.key || left.sqlClass !== right.sqlClass) continue;
      const [a, b] = [left, right].map(({ key }) => `"${tables.t.columnNames[key]}"`);
      const byHand = await bench.raw(`select id from public.t where ${a} = ${b}`).then(
        () => "Postgres accepts the bare pair",
        () => "Postgres refuses the bare pair",
      );
      let builder = "the builder runs it";
      try {
        const query = (from(tables.t) as unknown as Loose)
          .where((r) => r[left.key]!.eq(r[right.key]))
          .select((r) => ({ id: r["id"] }));
        const { text, params } = query.toSql();
        try {
          const { rows } = await bench.drivers.loaded.query(text, params);
          const cast = `select id from public.t where ${a}::${left.baseType} = ${b}::${right.baseType}`;
          const answer = await bench.raw(cast).catch(() => undefined);
          if (
            answer !== undefined &&
            !isDeepStrictEqual(
              new Set(rows.map(({ id }) => id)),
              new Set(answer.map(({ id }) => id)),
            )
          ) {
            builder = "the builder runs it with a WRONG answer";
          }
        } catch (error) {
          builder = `the builder sends it and FAILS: ${show(error instanceof Error ? error.message.replaceAll(/: .*/gu, "") : error)}`;
        }
      } catch {
        builder = "the builder refuses it";
      }
      const outcome = `${builder}; ${byHand}`;
      tally.set(outcome, [...(tally.get(outcome) ?? []), `${left.key}=${right.key}`]);
    }
  }
  for (const [outcome, list] of tally) {
    console.log(
      `- ${list.length} pairs: ${outcome}\n  ${list.slice(0, 12).join(" ")}${list.length > 12 ? " ..." : ""}`,
    );
  }
}

await withBench(async (bench) => {
  const { today } = await import("./statements.ts");
  const results = await runAll(bench, today);
  console.log("## Every statement, with its first operand\n");
  printStatements(results);
  console.log("\n## Kind by use (refused*: Postgres refuses it by hand on the base type too)\n");
  printTable(results);
  console.log("\n## Failing cells\n");
  printFailures(results);
  console.log("\n## Columns of two kinds in one SQL class\n");
  await pairs(bench);
  console.log("");
  printCounts(results);
});
