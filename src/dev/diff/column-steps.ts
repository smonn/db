import { quoteIdentifier } from "../../runtime/internal/index.ts";
import type { Catalog, Key } from "../catalog/index.ts";
import {
  columnRetypeHazards,
  droppedGeneratedHazards,
  fillsEachRow,
  retypeClause,
} from "./column-hazards.ts";
import { REWRITE, type HazardKind } from "./hazards.ts";
import { alterColumn, alterTable, columnDefinition, type FactOf } from "./statements.ts";

type Catalogs = { readonly from: Catalog; readonly to: Catalog };
type Column = FactOf<"column">;

/** The shapes of a step in `actions.ts`, which imports this module, so it can't import its type. */
type ColumnStep = {
  readonly render: (column: Column, catalogs: Catalogs) => string;
  readonly hazards: (
    action: { readonly fact: Column },
    catalogs: Catalogs,
  ) => readonly HazardKind[];
};

type RetypeStep = {
  readonly render: (
    column: Column,
    catalogs: Catalogs,
    action: { readonly before: Column },
  ) => string;
  readonly hazards: (
    action: { readonly fact: Column; readonly before: Column },
    catalogs: Catalogs,
  ) => readonly HazardKind[];
};

/**
 * The kind of fact each column drop, add, or retype acts on. A generated column drops and adds as a
 * kind of its own, so it can drop before the columns its expression reads and be added after them.
 */
export type ColumnTarget = {
  "drop generated column": "column";
  "drop column": "column";
  "add column": "column";
  "add generated column": "column";
  "alter type": "column";
};

/** What a column action needs beyond its fact. */
export type ColumnCarries = {
  /** The column as the `from` catalog has it, since a type change's hazards depend on both types. */
  "alter type": { readonly before: Column };
};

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

function addHazards({ fact }: { readonly fact: Column }, { to }: Catalogs): readonly HazardKind[] {
  return fillsEachRow(fact, to) ? REWRITE : [];
}

export const COLUMN_STEPS: {
  readonly [K in Exclude<keyof ColumnTarget, "alter type">]: ColumnStep;
} & { readonly "alter type": RetypeStep } = {
  "drop generated column": {
    render: dropColumn,
    hazards: ({ fact }, { to }) => droppedGeneratedHazards(fact, to),
  },
  "drop column": { render: dropColumn, hazards: () => ["data_loss"] },
  "add column": { render: addColumn, hazards: addHazards },
  "add generated column": { render: addColumn, hazards: addHazards },
  "alter type": {
    render: (column, catalogs, { before }) =>
      `${alterColumn(column, catalogs.to)} ${retypeClause(before, column, catalogs)};`,
    hazards: ({ before, fact }, catalogs) => columnRetypeHazards(before, fact, catalogs),
  },
};
