import { quoteIdentifier } from "../../runtime/internal/index.ts";
import type { Catalog, Key } from "../catalog/index.ts";
import { columnRetypeHazards, fillsEachRow } from "./column-hazards.ts";
import { REWRITE, type OrderedHazards } from "./hazards.ts";
import { alterColumn, alterTable, columnDefinition, type FactOf } from "./statements.ts";
import type { Catalogs, ColumnTarget, Steps } from "./steps.ts";

type Column = FactOf<"column">;

/** Whether `from` has the table at `key`, not a type that a table of its name replaces. */
export function holdsRows(from: Catalog, key: Key): boolean {
  return from.get(key)?.kind === "table";
}

function dropColumn(column: Column, { from }: Catalogs): string {
  return `${alterTable(column, from)} drop column ${quoteIdentifier(column.name)};`;
}

function addColumn(column: Column, { to }: Catalogs): string {
  return `${alterTable(column, to)} add column ${columnDefinition(column, to)};`;
}

function addHazards({ fact }: { readonly fact: Column }, { to }: Catalogs): OrderedHazards {
  return fillsEachRow(fact, to) ? REWRITE : [];
}

export const COLUMN_STEPS: Steps<keyof ColumnTarget> = {
  "drop generated column": {
    render: dropColumn,
    // An expression it comes back with computes the same values from the columns it reads.
    hazards: ({ back }) => (back?.storage === undefined ? ["data_loss"] : []),
  },
  "drop column": { render: dropColumn, hazards: () => ["data_loss"] },
  "add column": { render: addColumn, hazards: addHazards },
  "add generated column": { render: addColumn, hazards: addHazards },
  "alter type": {
    render: (column, { to }, { using }) =>
      `${alterColumn(column, to)} type ${column.payload.type}${using};`,
    hazards: ({ before, fact }, catalogs) => columnRetypeHazards(before, fact, catalogs),
  },
};
