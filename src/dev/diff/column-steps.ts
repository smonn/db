import { quoteIdentifier } from "../../runtime/internal/index.ts";
import type { Catalog, Key } from "../catalog/index.ts";
import {
  columnRetypeHazards,
  droppedGeneratedHazards,
  fillsEachRow,
  retypeClause,
} from "./column-hazards.ts";
import { REWRITE, type OrderedHazards } from "./hazards.ts";
import { alterColumn, alterTable, columnDefinition, type FactOf } from "./statements.ts";
import { step, type Catalogs } from "./steps.ts";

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

export const COLUMN_STEPS = {
  "drop generated column": step<"column">({
    walk: "drop",
    render: dropColumn,
    hazards: ({ fact }, { to }) => droppedGeneratedHazards(fact, to),
  }),
  "drop column": step<"column">({ walk: "drop", render: dropColumn, hazards: () => ["data_loss"] }),
  "add column": step<"column">({ walk: "none", render: addColumn, hazards: addHazards }),
  "add generated column": step<"column">({ walk: "none", render: addColumn, hazards: addHazards }),
  "alter type": step<"column", { readonly before: FactOf<"column"> }>({
    walk: "retype",
    render: (column, catalogs, { before }) =>
      `${alterColumn(column, catalogs.to)} ${retypeClause(before, column, catalogs)};`,
    hazards: ({ before, fact }, catalogs) => columnRetypeHazards(before, fact, catalogs),
  }),
};
