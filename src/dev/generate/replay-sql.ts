import { migrationSqlTokens } from "../../runtime/internal/index.ts";
import type { Queryable } from "../../runtime/ports/index.ts";
import { replayTable, type ReplayTable } from "./replay-tables.ts";

const TEXT = 25;
const INTEGER = 23;
const SYMBOLS = new Set("0123456789.,=()");

export type ReplayContext = {
  readonly dev: Queryable;
  readonly tracking: string;
  readonly ddl: boolean;
  readonly builtinText: boolean;
  readonly publicPath: boolean;
  readonly tables: Map<string, ReplayTable | undefined>;
  readonly dropped: Set<string>;
  readonly indexes: Set<string>;
};

// Keep quoted identifiers distinct from keywords. In particular, "integer" can name a domain.
function word(token: string): string | undefined {
  const identifier = /"([a-z_][a-z_0-9]{0,62})"/u.exec(token);
  if (identifier?.[0] === token) return "@" + identifier[1];
  if (/^[A-Za-z_]\w{0,62}$/u.test(token)) return token.toLowerCase();
  return SYMBOLS.has(token) ? token : textLiteral(token);
}

function textLiteral(token: string) {
  const literal = /'\w*'|\$\$\w*\$\$/u.exec(token);
  return literal?.[0] === token ? token : undefined;
}

function* statements(sql: string): Generator<string | undefined> {
  const words: (string | undefined)[] = [];
  for (const token of migrationSqlTokens(sql)) {
    if (/^(?:[ \t-\r]|--|\/\*)/u.test(token)) continue;
    if (token === ";") {
      if (words.length > 0) yield normalized(words);
      words.length = 0;
    } else words.push(word(token));
  }
  if (words.length > 0) yield normalized(words);
}

function normalized(words: readonly (string | undefined)[]) {
  return words.includes(undefined) ? undefined : words.join(" ");
}

function update(dev: Queryable, table: ReplayTable, action: string) {
  const set = /^set @?(\w+) = @?([a-z_]\w*|'\w*'|\$\$\w*\$\$)$/u.exec(action);
  if (!table.writable || set === null || table.columns.get(set[1]!)?.type !== TEXT) return false;
  return textValue(dev, table, set[2]!);
}

async function textValue(dev: Queryable, table: ReplayTable, value: string) {
  if (!/^\w/u.test(value)) return true;
  if (table.columns.get(value)?.type !== TEXT) return false;
  const { rows } = await dev.query(
    "select not exists (select from pg_catalog.pg_get_keywords() where word = $1) as identifier",
    [value],
  );
  return rows[0]!["identifier"] === true;
}

function changeColumn(context: ReplayContext, columns: ReplayTable["columns"], action: string) {
  const change = /^(?:drop column @?(\w+)(?: , |$))?(?:add column @?(\w+) (text|integer))?$/u.exec(
    action,
  );
  if (change === null) return false;
  const [, drop, add, type] = change;
  if (drop !== undefined && !dropColumn(context, columns, drop)) return false;
  if (add === undefined) return true;
  const oid = columnType(type!, context);
  if (oid === undefined) return false;
  columns.set(add, { type: oid });
  return true;
}

function columnType(type: string, context: ReplayContext) {
  if (type === "integer") return INTEGER;
  return context.builtinText ? TEXT : undefined;
}

function dropColumn(context: ReplayContext, columns: ReplayTable["columns"], name: string) {
  const original = columns.get(name)?.original;
  if (original !== undefined) context.dropped.add(original);
  return columns.delete(name);
}

type Target = {
  readonly schema: string;
  readonly name: string;
  readonly key: string;
  readonly action: string;
};

function alter(context: ReplayContext, target: Target, table: ReplayTable) {
  const { action } = target;
  const rename = /^rename to @?(\w+)$/u.exec(action);
  if (rename !== null) {
    context.tables.set(target.key, undefined);
    context.tables.set(target.schema + "." + rename[1], table);
    return true;
  }
  const column = /^rename column @?(\w+) to @?(\w+)$/u.exec(action);
  if (column === null) return changeColumn(context, table.columns, action);
  const old = table.columns.get(column[1]!);
  if (old === undefined) return false;
  table.columns.delete(column[1]!);
  table.columns.set(column[2]!, old);
  return true;
}

function createIndex(context: ReplayContext, table: ReplayTable, index: string, target: Target) {
  const column = /^\( @?(\w+) \)$/u.exec(target.action);
  if (column === null || table.columns.get(column[1]!)?.type !== INTEGER) return false;
  context.indexes.add(target.schema + "." + index);
  return true;
}

async function resolve(context: ReplayContext, { schema, name, key }: Target) {
  if (!context.tables.has(key))
    context.tables.set(key, await replayTable(context.dev, schema, name));
  return context.tables.get(key);
}

function tableEffect(
  context: ReplayContext,
  target: Target,
  command: string,
  index: string | undefined,
) {
  const { action, key } = target;
  if (command === "drop index") return action === "" && context.indexes.delete(key);
  if (command === "create table") {
    context.tables.set(key, undefined);
    return context.builtinText && /^\( @?\w+ text(?: , @?\w+ text)* \)$/u.test(action);
  }
  return existingTable(context, target, command, index);
}

async function existingTable(
  context: ReplayContext,
  target: Target,
  command: string,
  index: string | undefined,
) {
  const table = await resolve(context, target);
  if (table === undefined) return false;
  if (command === "update") return update(context.dev, table, target.action);
  if (index === undefined) return alter(context, target, table);
  return createIndex(context, table, index, target);
}

function permitted(context: ReplayContext, command: string, schema: string) {
  return schema !== context.tracking && (command === "update" || context.ddl);
}

function proven(statement: string, context: ReplayContext) {
  if (
    /^(?:select \d(?: \d)*|set transaction read (?:write|only)|reset default_transaction_read_only)$/u.test(
      statement,
    )
  )
    return true;
  const match =
    /(alter table|create table|update|create index @?(\w+) on|drop index) (?:@?(\w+) \. )?@?(\w+)(?: (.+))?/u.exec(
      statement,
    );
  if (match?.[0] !== statement) return false;
  return proveTarget(context, match);
}

function proveTarget(context: ReplayContext, match: RegExpExecArray) {
  if (match[3] === undefined && !context.publicPath) return false;
  const [, command, index, schema = "public", name, action = ""] = match;
  if (!permitted(context, command!, schema)) return false;
  return tableEffect(
    context,
    { schema, name: name!, key: schema + "." + name, action },
    command!,
    index,
  );
}

export async function survivesReplay(
  sql: string,
  context: ReplayContext,
): Promise<(original: string) => boolean> {
  const safe = await Array.from(statements(sql)).reduce(
    async (previous, statement) =>
      (await previous) && statement !== undefined && proven(statement, context),
    Promise.resolve(true),
  );
  return (original) => safe && !context.dropped.has(original);
}
