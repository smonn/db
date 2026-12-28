import { qualified } from "../catalog/index.ts";
import { COLUMN_STEPS, holdsRows } from "./column-steps.ts";
import { DERIVED_STEPS } from "./derived-renames.ts";
import { SWAP_STEPS } from "./enum-swap.ts";
import { INDEX_LOCK, LONG_LOCK, REWRITE, WRITE_LOCK, type OrderedHazards } from "./hazards.ts";
import { renameSql } from "./rename-sql.ts";
import type { Action, ActionKind, Catalogs, Steps, Walk } from "./steps.ts";
import { TYPE_STEPS } from "./type-steps.ts";
import { createIndex, dropIndex } from "./index-statements.ts";
import {
  addConstraint,
  addForeignKey,
  alterColumn,
  createTable,
  defaultClause,
  dropConstraint,
  identityClause,
  type FactOf,
} from "./statements.ts";

const none = (): OrderedHazards => [];
const always =
  (...kinds: OrderedHazards) =>
  (): OrderedHazards =>
    kinds;

/**
 * Every action kind, with the SQL it renders.
 *
 * Each kind also declares its Hazards, so a new kind can't compile without a decision. A table
 * created in the same migration is empty, so only changes to a table `from` has can be slow.
 */
export const STEPS: Steps = {
  // Only the catalog changes, but app code on the old name breaks until it deploys (ADR-0024).
  "rename table": { walk: "none", render: renameStatement, hazards: always("rename") },
  "rename column": { walk: "none", render: renameStatement, hazards: always("rename") },
  "drop foreign key": { walk: "drop", render: dropConstraint, hazards: none },
  "drop unique": { walk: "drop", render: dropConstraint, hazards: none },
  // Only the catalog changes, like dropping a key.
  "drop index": { walk: "drop", render: dropIndex, hazards: none },
  "drop primary key": { walk: "drop", render: dropConstraint, hazards: none },
  ...COLUMN_STEPS,
  "drop table": {
    walk: "drop",
    render: (table, { from }) => `drop table ${qualified(table, from)};`,
    hazards: always("data_loss"),
  },
  "drop schema": {
    walk: "drop",
    render: (schema, { from }) => `drop schema ${qualified(schema, from)};`,
    hazards: none,
  },
  "create schema": {
    walk: "none",
    render: (schema, { to }) => `create schema ${qualified(schema, to)};`,
    hazards: none,
  },
  ...TYPE_STEPS,
  ...DERIVED_STEPS,
  ...SWAP_STEPS,
  "create table": { walk: "none", render: createTable, hazards: none },
  "drop default": {
    walk: "none",
    render: (fact, { from }) => `${alterColumn(fact, from)} drop default;`,
    hazards: none,
  },
  "drop identity": {
    walk: "none",
    render: (fact, { from }) => `${alterColumn(fact, from)} drop identity;`,
    hazards: none,
  },
  // Keeps the stored values, so the table is not rewritten.
  "drop expression": {
    walk: "remove",
    render: (fact, { from }) => `${alterColumn(fact, from)} drop expression;`,
    hazards: none,
  },
  // Reads every row under the lock to prove none is null.
  "set not null": {
    walk: "none",
    render: (column, { to }) => `${alterColumn(column, to)} set not null;`,
    hazards: always(...LONG_LOCK),
  },
  "drop not null": {
    walk: "none",
    render: (column, { to }) => `${alterColumn(column, to)} drop not null;`,
    hazards: none,
  },
  "set default": {
    walk: "none",
    render: (fact, { to }) => `${alterColumn(fact, to)} set default ${defaultClause(fact)};`,
    hazards: none,
  },
  // Recomputes a stored column under the lock; a virtual one computes on read.
  "set expression": {
    walk: "none",
    render: (fact, { to }) =>
      `${alterColumn(fact, to)} set expression as (${fact.payload.expression});`,
    hazards: ({ fact }) => (fact.payload.storage === "stored" ? REWRITE : []),
  },
  "add identity": {
    walk: "none",
    render: (fact, { to }) => `${alterColumn(fact, to)} add ${identityClause(fact)};`,
    hazards: none,
  },
  "set identity mode": {
    walk: "none",
    render: (fact, { to }) => `${alterColumn(fact, to)} set generated ${fact.payload.generated};`,
    hazards: none,
  },
  "add primary key": {
    walk: "none",
    render: (key, { to }) => addConstraint(key, "primary key", key.payload.columns, to),
    hazards: indexBuild,
  },
  "add unique": {
    walk: "none",
    render: (key, { to }) =>
      addConstraint(
        key,
        key.payload.nullsNotDistinct ? "unique nulls not distinct" : "unique",
        key.payload.columns,
        to,
      ),
    hazards: indexBuild,
  },
  "add index": {
    walk: "none",
    render: (index, { to }) => createIndex(index, to),
    // A table created in the same migration is empty, so only an existing table has rows to read.
    hazards: ({ fact }, { from }) => (holdsRows(from, fact.parent) ? INDEX_LOCK : []),
  },
  "add foreign key": {
    walk: "none",
    render: addForeignKey,
    // A table created in the same migration is empty, so only an existing table has rows to scan.
    hazards: ({ fact }, { from }) => (holdsRows(from, fact.parent) ? WRITE_LOCK : []),
  },
};

export function render<A extends ActionKind>(action: Action<A>, catalogs: Catalogs): string {
  return STEPS[action.kind].render(action.fact, catalogs, action);
}

function renameStatement(
  _fact: unknown,
  _catalogs: Catalogs,
  { rename }: Action<"rename table" | "rename column">,
): string {
  return renameSql(rename);
}

/** Each step declares its hazards in `HAZARD_KINDS` order, so the `-- hazard:` comments above a statement always read alike. */
export function hazardsOf<A extends ActionKind>(
  action: Action<A>,
  catalogs: Catalogs,
): OrderedHazards {
  return STEPS[action.kind].hazards(action, catalogs);
}

/**
 * Building the index holds ACCESS EXCLUSIVE while it reads every row. A table created in the same
 * migration is empty, so only a table `from` already has pays for it.
 */
function indexBuild(
  { fact }: { readonly fact: FactOf<"primary key" | "unique"> },
  { from }: Catalogs,
): OrderedHazards {
  return holdsRows(from, fact.parent) ? LONG_LOCK : [];
}

export function walkOf({ kind }: Action): Exclude<Walk, "rebuild"> {
  return STEPS[kind].walk;
}
