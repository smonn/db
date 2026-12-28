import { qualified } from "../catalog/index.ts";
import { COLUMN_STEPS, holdsRows } from "./column-steps.ts";
import { DERIVED_STEPS } from "./derived-renames.ts";
import { SWAP_STEPS } from "./enum-swap.ts";
import { INDEX_LOCK, LONG_LOCK, REWRITE, WRITE_LOCK, type OrderedHazards } from "./hazards.ts";
import { renameSql } from "./rename-sql.ts";
import { step, type Catalogs, type Step, type Walk } from "./steps.ts";
import type { ColumnRename, TableRename } from "../catalog/index.ts";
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
export const STEPS = {
  // Only the catalog changes, but app code on the old name breaks until it deploys (ADR-0024).
  "rename table": step<"table", { readonly rename: TableRename }>({
    walk: "none",
    render: renameStatement,
    hazards: always("rename"),
  }),
  "rename column": step<"column", { readonly rename: ColumnRename }>({
    walk: "none",
    render: renameStatement,
    hazards: always("rename"),
  }),
  "drop foreign key": step<"foreign key">({ walk: "drop", render: dropConstraint, hazards: none }),
  "drop unique": step<"unique">({ walk: "drop", render: dropConstraint, hazards: none }),
  // Only the catalog changes, like dropping a key.
  "drop index": step<"index">({ walk: "drop", render: dropIndex, hazards: none }),
  "drop primary key": step<"primary key">({ walk: "drop", render: dropConstraint, hazards: none }),
  ...COLUMN_STEPS,
  "drop table": step<"table">({
    walk: "drop",
    render: (table, { from }) => `drop table ${qualified(table, from)};`,
    hazards: always("data_loss"),
  }),
  "drop schema": step<"schema">({
    walk: "drop",
    render: (schema, { from }) => `drop schema ${qualified(schema, from)};`,
    hazards: none,
  }),
  "create schema": step<"schema">({
    walk: "none",
    render: (schema, { to }) => `create schema ${qualified(schema, to)};`,
    hazards: none,
  }),
  ...TYPE_STEPS,
  ...DERIVED_STEPS,
  ...SWAP_STEPS,
  "create table": step<"table">({ walk: "none", render: createTable, hazards: none }),
  "drop default": step<"default">({
    walk: "none",
    render: (fact, { from }) => `${alterColumn(fact, from)} drop default;`,
    hazards: none,
  }),
  "drop identity": step<"identity">({
    walk: "none",
    render: (fact, { from }) => `${alterColumn(fact, from)} drop identity;`,
    hazards: none,
  }),
  // Keeps the stored values, so the table is not rewritten.
  "drop expression": step<"generated">({
    walk: "remove",
    render: (fact, { from }) => `${alterColumn(fact, from)} drop expression;`,
    hazards: none,
  }),
  // Reads every row under the lock to prove none is null.
  "set not null": step<"column">({
    walk: "none",
    render: (column, { to }) => `${alterColumn(column, to)} set not null;`,
    hazards: always(...LONG_LOCK),
  }),
  "drop not null": step<"column">({
    walk: "none",
    render: (column, { to }) => `${alterColumn(column, to)} drop not null;`,
    hazards: none,
  }),
  "set default": step<"default">({
    walk: "none",
    render: (fact, { to }) => `${alterColumn(fact, to)} set default ${defaultClause(fact)};`,
    hazards: none,
  }),
  // Recomputes a stored column under the lock; a virtual one computes on read.
  "set expression": step<"generated">({
    walk: "none",
    render: (fact, { to }) =>
      `${alterColumn(fact, to)} set expression as (${fact.payload.expression});`,
    hazards: ({ fact }) => (fact.payload.storage === "stored" ? REWRITE : []),
  }),
  "add identity": step<"identity">({
    walk: "none",
    render: (fact, { to }) => `${alterColumn(fact, to)} add ${identityClause(fact)};`,
    hazards: none,
  }),
  "set identity mode": step<"identity">({
    walk: "none",
    render: (fact, { to }) => `${alterColumn(fact, to)} set generated ${fact.payload.generated};`,
    hazards: none,
  }),
  "add primary key": step<"primary key">({
    walk: "none",
    render: (key, { to }) => addConstraint(key, "primary key", key.payload.columns, to),
    hazards: indexBuild,
  }),
  "add unique": step<"unique">({
    walk: "none",
    render: (key, { to }) =>
      addConstraint(
        key,
        key.payload.nullsNotDistinct ? "unique nulls not distinct" : "unique",
        key.payload.columns,
        to,
      ),
    hazards: indexBuild,
  }),
  "add index": step<"index">({
    walk: "none",
    render: (index, { to }) => createIndex(index, to),
    // A table created in the same migration is empty, so only an existing table has rows to read.
    hazards: ({ fact }, { from }) => (holdsRows(from, fact.parent) ? INDEX_LOCK : []),
  }),
  "add foreign key": step<"foreign key">({
    walk: "none",
    render: addForeignKey,
    // A table created in the same migration is empty, so only an existing table has rows to scan.
    hazards: ({ fact }, { from }) => (holdsRows(from, fact.parent) ? WRITE_LOCK : []),
  }),
};

type Steps = typeof STEPS;
export type ActionKind = keyof Steps;
type Declared<K extends ActionKind> = NonNullable<Steps[K]["~action"]>;
type Table = { readonly [K in ActionKind]: Step<Declared<K>["fact"], Declared<K>["carries"]> };

/**
 * One statement-sized change. Drops and declared renames use the `from` catalog, which already
 * holds the declared renames. Creates and derived renames use `to`.
 */
export type Action<A extends ActionKind = ActionKind> = {
  [K in A]: {
    readonly kind: K;
    readonly fact: FactOf<Declared<K>["fact"]>;
  } & Declared<K>["carries"];
}[A];

const TABLE: Table = STEPS;

export function render<A extends ActionKind>(action: Action<A>, catalogs: Catalogs): string {
  return TABLE[action.kind].render(action.fact, catalogs, action);
}

function renameStatement(
  _fact: unknown,
  _catalogs: Catalogs,
  { rename }: { readonly rename: TableRename | ColumnRename },
): string {
  return renameSql(rename);
}

/** Each step declares its hazards in `HAZARD_KINDS` order, so the `-- hazard:` comments above a statement always read alike. */
export function hazardsOf<A extends ActionKind>(
  action: Action<A>,
  catalogs: Catalogs,
): OrderedHazards {
  return TABLE[action.kind].hazards(action, catalogs);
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
