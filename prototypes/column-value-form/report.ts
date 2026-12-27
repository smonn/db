// PROTOTYPE, never merged. Runs every cell through one builder and prints the kind-by-use table.
import { runCell, show, type Bench, type Cell } from "./harness.ts";
import { kinds, uses, type Kind, type Use } from "./kinds.ts";
import type { Build } from "./statements.ts";

export type Result = { readonly kind: Kind; readonly use: Use; readonly cell: Cell };

export async function runAll(bench: Bench, build: Build): Promise<Result[]> {
  const results: Result[] = [];
  for (const kind of kinds) {
    for (const use of uses)
      results.push({ kind, use, cell: await runCell(bench, build, kind, use) });
  }
  return results;
}

const marks = {
  ok: "ok",
  "refused by Postgres": "REFUSED",
  "refused by the builder": "THREW",
  "wrong value": "WRONG",
  "not offered": "-",
} as const;

const mark = (cell: Cell): string =>
  cell.status !== "not offered" && cell.inherent ? "refused*" : marks[cell.status];

export function printStatements(results: readonly Result[]): void {
  for (const { kind, use, cell } of results) {
    if (cell.status === "not offered") continue;
    console.log(`${kind.key} ${use}: ${mark(cell)}\n  ${cell.text}\n  ${show(cell.params)}`);
  }
}

export function printTable(results: readonly Result[]): void {
  const width = Math.max(...kinds.map(({ key }) => key.length));
  const pad = (text: string): string => text.padEnd(9);
  const header = `| ${"kind".padEnd(width)} | ${uses.map((use) => pad(use.replace("doUpdateColumn", "doUpdCol"))).join(" | ")} |`;
  console.log(header);
  console.log(header.replaceAll(/[^|]/gu, "-"));
  for (const { key } of kinds) {
    const cells = results.filter(({ kind }) => kind.key === key).map(({ cell }) => pad(mark(cell)));
    console.log(`| ${key.padEnd(width)} | ${cells.join(" | ")} |`);
  }
}

export function failing(results: readonly Result[]): Result[] {
  return results.filter(({ cell }) => cell.status !== "ok" && cell.status !== "not offered");
}

export function printFailures(results: readonly Result[]): void {
  for (const { kind, use, cell } of failing(results)) {
    if (cell.status === "not offered") continue;
    const why = [cell.inherent ? "by hand too" : "", kind.forged ? "forged" : ""].filter(Boolean);
    console.log(
      `- ${kind.key} ${use}: ${cell.status}${why.length > 0 ? ` (${why.join(", ")})` : ""}, ${cell.failures.length} of ${cell.runs} runs\n  ${cell.text}  ${show(cell.params)}`,
    );
    const distinct = new Map(cell.failures.map((text) => [text.replace(/^\w+: /u, ""), text]));
    for (const text of [...distinct.keys()].slice(0, 3)) {
      const seen = cell.failures
        .filter((failure) => failure.endsWith(text))
        .map((failure) => failure.split(":")[0]);
      console.log(`  ${[...new Set(seen)].join("+")}: ${text}`);
    }
  }
}

export function printCounts(results: readonly Result[]): void {
  const count = (test: (result: Result) => boolean): number => results.filter(test).length;
  const runs = results.reduce(
    (sum, { cell }) => sum + (cell.status === "not offered" ? 0 : cell.runs),
    0,
  );
  const bad = failing(results);
  console.log(
    [
      `${results.length} cells: ${count(({ cell }) => cell.status === "ok")} ok`,
      `${count(({ cell }) => cell.status === "not offered")} not offered by the types`,
      `${bad.length} failing, of which ${bad.filter(({ kind }) => kind.forged).length} on a forged json kind and ${bad.filter(({ kind }) => !kind.forged).length} on a kind a user can write`,
      `${runs} statements run`,
    ].join("; "),
  );
}
