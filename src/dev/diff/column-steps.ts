import { quoteIdentifier } from "../../runtime/internal/index.ts";
import type { Catalog, Key } from "../catalog/index.ts";
import { droppedGeneratedHazards, fillsEachRow } from "./column-hazards.ts";
import { REWRITE, type OrderedHazards } from "./hazards.ts";
import type { Retype } from "./retype.ts";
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

/** An enum takes the cast a swap writes, since no implicit one reaches it. */
function alterType(column: Column, { to }: Catalogs, { using }: Retype): string {
  const { type } = column.payload;
  const cast = using ? ` using ${quoteIdentifier(column.name)}::text::${type}` : "";
  return `${alterColumn(column, to)} type ${type}${cast};`;
}

function addHazards({ fact }: { readonly fact: Column }, { to }: Catalogs): OrderedHazards {
  return fillsEachRow(fact, to) ? REWRITE : [];
}

export const COLUMN_STEPS: Steps<keyof ColumnTarget> = {
  "drop generated column": {
    render: dropColumn,
    hazards: ({ fact }, { to }) => droppedGeneratedHazards(fact, to),
  },
  "drop column": { render: dropColumn, hazards: () => ["data_loss"] },
  "add column": { render: addColumn, hazards: addHazards },
  "add generated column": { render: addColumn, hazards: addHazards },
  "alter type": {
    render: (column, catalogs, { retype }) => alterType(column, catalogs, retype),
    hazards: ({ retype }) => retype.hazards,
  },
};
