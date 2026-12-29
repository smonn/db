import * as fc from "fast-check";
import { expect, it } from "vitest";
import { cases, RUNS_PER_SEED, SEEDS } from "./convergence-pairs.test-helper.ts";
import type { ColumnSpec, Spec } from "./convergence-specs.test-helper.ts";

const KINDS = ["table", "column", "enum", "domain"] as const;

type Named = { readonly name: string; readonly renamedFrom?: string };

const plain = <T extends Named>({ renamedFrom, ...spec }: T) => ({
  ...spec,
  name: renamedFrom ?? spec.name,
});

/** `spec` with every rename undone. */
function unrenamed(spec: Spec): Spec {
  const types = new Map([...spec.enums, ...spec.domains].map((type) => [type.name, type]));
  const tables = spec.tables.map((table) => {
    const columns = new Map(table.columns.map((column) => [column.name, plain(column).name]));
    const over = <T extends { readonly columns: readonly string[] }>(key: T): T => ({
      ...key,
      columns: key.columns.map((name) => columns.get(name)!),
    });
    return plain({
      ...table,
      columns: table.columns.map((column) =>
        plain({ ...column, type: types.get(column.type)?.renamedFrom ?? column.type }),
      ),
      primaryKey: table.primaryKey === undefined ? undefined : over(table.primaryKey),
      uniques: table.uniques.map((unique) => over(unique)),
      indexes: table.indexes.map((index) => over(index)),
    });
  });
  return {
    enums: spec.enums.map((entry) => plain(entry)),
    domains: spec.domains.map((entry) => plain(entry)),
    tables,
  };
}

function renamedKinds(spec: Spec): string[] {
  const renamed: Record<(typeof KINDS)[number], readonly Named[]> = {
    table: spec.tables,
    column: spec.tables.flatMap((table) => table.columns),
    enum: spec.enums,
    domain: spec.domains,
  };
  return KINDS.filter((kind) => renamed[kind].some(({ renamedFrom }) => renamedFrom !== undefined));
}

/** Whether Postgres converts the column without a hand edit, so generate doesn't refuse it. */
const converts = (column: ColumnSpec, next: ColumnSpec): boolean =>
  next.array === column.array &&
  ((next.type === "text" && column.type !== "text") ||
    (column.type === "integer" && next.type === "bigint"));

// JSON, since fast-check draws some records without a prototype.
const written = ({ enums, domains, tables }: Spec): string =>
  JSON.stringify([enums, domains, tables]);

/** What `to` does besides rename: drop a table or column, retype a kept column, or nothing. */
function beside(from: Spec, to: Spec): string[] {
  const after = unrenamed(to);
  if (written(after) === written(from)) return ["alone"];
  const columns = from.tables.flatMap((table) =>
    table.columns.map((column) => ({
      column,
      next: after.tables
        .find(({ name }) => name === table.name)
        ?.columns.find(({ name }) => name === column.name),
    })),
  );
  const dropped = columns.some(({ next }) => next === undefined);
  const retyped = columns.some(({ column, next }) => next !== undefined && converts(column, next));
  return [...(dropped ? ["beside a drop"] : []), ...(retyped ? ["beside a retype"] : [])];
}

const CHANGES = ["alone", "beside a drop", "beside a retype"] as const;

const cell = (kind: string, change: string, uncommitted: boolean): string =>
  `${kind} rename ${change}, ${uncommitted ? "uncommitted" : "committed"}`;

/** The renames a case tries, one string each. A rename is alone only when no other kind renames. */
function cellsOf([[from, to], uncommitted]: [[Spec, Spec], boolean]): string[] {
  const kinds = renamedKinds(to);
  return beside(from, to).flatMap((change) =>
    (change === "alone" && kinds.length > 1 ? [] : kinds).map((kind) =>
      cell(kind, change, uncommitted),
    ),
  );
}

it("draws each rename alone, beside a drop, and beside a retype on each Dev database path", async () => {
  const drawn = await Promise.all(
    SEEDS.map((seed) => fc.sample(cases, { seed, numRuns: RUNS_PER_SEED })),
  );
  const covered = new Set(drawn.flat().flatMap((each) => cellsOf(each)));
  const wanted = KINDS.flatMap((kind) =>
    CHANGES.flatMap((change) => [cell(kind, change, false), cell(kind, change, true)]),
  );

  expect(wanted.filter((each) => !covered.has(each))).toStrictEqual([]);
});
