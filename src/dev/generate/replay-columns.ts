import type { Queryable } from "../../runtime/ports/index.ts";
import type { Blocker } from "./blockers.ts";
import { replayEffect, type ReplayContext } from "./replay-sql.ts";

// The sequence's relation OID is local to its database, so omit it from the definition.
// Comments and grants have no pg_depend edge (ADR-0025).
const OBJECTS = `
  select i.type || ' ' || i.identity as blocker,
    case when k.oid is not null then pg_get_constraintdef(k.oid)
         when j.indexrelid is not null then pg_get_indexdef(j.indexrelid)
         when s.seqrelid is not null then (to_jsonb(s) - 'seqrelid')::text end as signature
  from pg_depend d
    left join pg_constraint k on d.classid = 'pg_constraint'::regclass and k.oid = d.objid
    left join pg_index j on d.classid = 'pg_class'::regclass and j.indexrelid = d.objid
    left join pg_sequence s on d.classid = 'pg_class'::regclass and s.seqrelid = d.objid
    left join pg_depend o on o.classid = d.classid and o.objid = d.objid and o.deptype = 'i'
    cross join lateral pg_identify_object(coalesce(o.refclassid,d.classid),
      coalesce(o.refobjid,d.objid),coalesce(o.refobjsubid,d.objsubid)) i
  where d.refclassid = 'pg_class'::regclass and d.refobjid = a.attrelid
    and d.refobjsubid = a.attnum and d.deptype = 'a'
    and k.contype is distinct from 'n'
    and not exists (select from pg_attrdef f where d.classid = 'pg_attrdef'::regclass
      and f.oid = d.objid and f.adrelid = a.attrelid and f.adnum = a.attnum)
  union all
  select 'column comment ' || quote_literal(d.description), null from pg_description d
  where d.classoid = 'pg_class'::regclass and d.objoid = a.attrelid and d.objsubid = a.attnum
  union all
  select 'column grant ' || x.privilege_type || ' to ' ||
    case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end,
    format('%s %s', x.grantor, x.is_grantable)
  from aclexplode(a.attacl) x where x.grantee <> c.relowner`;

// Even identical multi-schema paths can resolve a name differently when Dev has extra tables.
const PUBLIC_PATH = "current_schemas(true) = array['pg_catalog', 'public']::name[]";

// A literal assignment can evaluate a Dev CHECK or index expression. Check UPDATE hooks
// database-wide because earlier files can rename the table. Marker writes have fixed targets.
const CANDIDATES = `
with hooks(relid, inserts, updates, deletes) as (
  select tgrelid, tgtype & 4 <> 0, tgtype & 16 <> 0, tgtype & 8 <> 0
  from pg_trigger where not tgisinternal and tgenabled <> 'D'
  union all
  select ev_class, ev_type = '3', ev_type = '2', ev_type = '4'
  from pg_rewrite where ev_enabled <> 'D' and ev_class <> 'pg_catalog.pg_settings'::regclass
  union all
  select a.attrelid, true, true, false
  from pg_attribute a join pg_type t on t.oid = a.atttypid
    join pg_class c on c.oid = a.attrelid
  where c.relkind in ('r','p') and t.typtype = 'd' and t.typdefaultbin is not null
  union all
  select coalesce(k.conrelid, f.adrelid, j.indrelid, p.polrelid), true, true, p.oid is not null
  from pg_depend d
    left join pg_constraint k on d.classid = 'pg_constraint'::regclass and k.oid = d.objid
    left join pg_attrdef f on d.classid = 'pg_attrdef'::regclass and f.oid = d.objid
    left join pg_index j on d.classid = 'pg_class'::regclass and j.indexrelid = d.objid
    left join pg_policy p on d.classid = 'pg_policy'::regclass and p.oid = d.objid
  where d.refclassid in ('pg_proc'::regclass, 'pg_operator'::regclass)
    and coalesce(k.conrelid, f.adrelid, j.indrelid, p.polrelid) is not null
), markers as (
  select c.relname, h.inserts, h.deletes
  from hooks h join pg_class c on c.oid = h.relid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = $1
)
select n.nspname, c.relname, a.attname, format_type(a.atttypid,a.atttypmod) as datatype,
  format('%I.%I.%I',n.nspname,c.relname,a.attname) as original,
  ${PUBLIC_PATH} as public_path,
  exists(select from pg_event_trigger where evtenabled <> 'D') as ddl,
  exists(select from hooks where updates) as updates,
  exists(select from markers where relname = 'migrations' and inserts) as record_migration,
  exists(select from markers where relname = 'current' and deletes) as clear_current,
  exists(select from markers where relname = 'current' and inserts) as record_current,
  jsonb_agg(distinct to_jsonb(b)) as blockers
from pg_class c join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid
  cross join lateral (${OBJECTS}) b
where c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped
  and n.nspname !~ '^pg_' and n.nspname not in ('information_schema', $1)
group by n.nspname,c.relname,a.attname,a.atttypid,a.atttypmod`;

const PREFIX = `
select d.original, a.attrelid, a.attnum, b.value ->> 'blocker' as blocker,
  d.public_path and ${PUBLIC_PATH} as public_path
from jsonb_to_recordset($1::text::jsonb)
  as d(nspname name, relname name, attname name, datatype text, original text, blockers jsonb, public_path boolean)
  left join pg_namespace n on n.nspname = d.nspname
  left join pg_class c on c.relnamespace = n.oid and c.relname = d.relname and c.relkind in ('r','p')
  left join pg_attribute a on a.attrelid = c.oid and a.attname = d.attname
    and a.attnum > 0 and not a.attisdropped and format_type(a.atttypid,a.atttypmod) = d.datatype
  cross join lateral jsonb_array_elements(d.blockers) b
where not exists (select from (${OBJECTS}) owned where to_jsonb(owned) = b.value)
order by d.original, blocker`;

const LIVE = `
select t.original, format('%I.%I.%I',n.nspname,c.relname,a.attname) as address
from jsonb_to_recordset($1::text::jsonb) as t(original text, attrelid oid, attnum smallint)
  join pg_attribute a using (attrelid,attnum)
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
where not a.attisdropped`;

type Slot = { readonly attrelid: number; readonly attnum: number };
type Column = {
  readonly original: string;
  readonly slot: Slot | undefined;
  readonly blockers: string[];
  last: string;
};

type Protection = {
  readonly columns: Column[];
  readonly context: ReplayContext;
  readonly recordMigration: boolean;
  readonly clearCurrent: boolean;
  readonly recordCurrent: boolean;
};

export async function protectedColumns(
  dev: Queryable,
  shadow: Queryable,
  tracking: string,
): Promise<Protection | undefined> {
  const candidates = await dev.query(CANDIDATES, [tracking]);
  const [first] = candidates.rows;
  if (first === undefined) return undefined;
  const { rows } = await shadow.query(PREFIX, [JSON.stringify(candidates.rows)]);
  const columns = new Map<string, Column>();
  for (const row of rows) {
    const original = String(row["original"]);
    const slot =
      row["attrelid"] === null
        ? undefined
        : { attrelid: Number(row["attrelid"]), attnum: Number(row["attnum"]) };
    const column: Column = columns.get(original) ?? {
      original,
      slot,
      last: original,
      blockers: [],
    };
    column.blockers.push(String(row["blocker"]));
    columns.set(original, column);
  }
  const context = {
    ddl: first["ddl"] === true,
    updates: first["updates"] === true,
    publicPath: rows[0]?.["public_path"] === true,
  };
  return {
    columns: [...columns.values()],
    context,
    recordMigration: first["record_migration"] === true,
    clearCurrent: first["clear_current"] === true,
    recordCurrent: first["record_current"] === true,
  };
}

async function liveNames(shadow: Queryable, columns: readonly Column[]) {
  const slots = columns.flatMap((c) =>
    c.slot === undefined ? [] : [{ original: c.original, ...c.slot }],
  );
  if (slots.length === 0) return new Map<string, string>();
  const { rows } = await shadow.query(LIVE, [JSON.stringify(slots)]);
  return new Map(rows.map((row) => [String(row["original"]), String(row["address"])]));
}

type File = { readonly filename: string; readonly body: string };

function reasonFor(
  column: Column,
  name: string | undefined,
  effect: ReturnType<typeof replayEffect>,
  filename: string,
): string | undefined {
  if (column.slot !== undefined && name === undefined) return `dropped in ${filename}`;
  if (effect === "unknown" || (effect === "check slot" && column.slot === undefined))
    return `cannot prove it survives ${filename} on Dev`;
  return undefined;
}

export type ReplayBlocker = Blocker & { readonly original: string };

function refusal({ original, last, blockers }: Column, reason: string): ReplayBlocker[] {
  const address = original === last ? original : `${original} (last seen as ${last})`;
  const target = `table column ${address}, ${reason}`;
  return blockers.map((blocker) => ({ original, target, blocker }));
}

export function markerBlockers(
  protection: Protection,
  pending: string | undefined,
  current: boolean,
): ReplayBlocker[] {
  let write: string;
  if (pending !== undefined && protection.recordMigration) write = `recording ${pending}`;
  else if (protection.clearCurrent) write = "clearing the Current marker";
  else if (current && protection.recordCurrent) write = "recording current.sql";
  else return [];
  return protection.columns.flatMap((column) =>
    refusal(column, `cannot prove it survives ${write} on Dev`),
  );
}

export async function checkpoint(
  shadow: Queryable,
  protection: Protection | undefined,
  file: File,
  blocked: ReplayBlocker[],
): Promise<void> {
  if (protection === undefined) return;
  const { columns, context } = protection;
  if (columns.length === 0) return;
  const names = await liveNames(shadow, columns);
  const effect = replayEffect(file.body, context);
  for (const column of columns.splice(0)) {
    const { original, last } = column;
    const name = names.get(original);
    const reason = reasonFor(column, name, effect, file.filename);
    if (reason === undefined) {
      column.last = name ?? last;
      columns.push(column);
      continue;
    }
    blocked.push(...refusal(column, reason));
  }
}
