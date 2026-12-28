import type { TrackingSchema } from "../../runtime/internal/index.ts";
import type { DriverRow, Queryable, Session } from "../../runtime/ports/index.ts";
import { appliedRenames, type Rename } from "../catalog/index.ts";
import { introspect } from "../introspect/index.ts";
import type { Blocker } from "./blockers.ts";
import { survivesReplay, type ReplayContext } from "./replay-sql.ts";
import { MARKERS } from "./replay-tables.ts";
import { withRenames } from "./shadow-renames.ts";

// The sequence's relation OID is local to its database, so omit it from the definition.
// Comments and grants have no pg_depend edge (ADR-0025).
const OBJECTS = `
  select i.type || ' ' || i.identity as blocker,
    case when k.oid is not null then pg_get_constraintdef(k.oid)
         when j.indexrelid is not null then pg_get_indexdef(j.indexrelid)
         when s.seqrelid is not null then jsonb_build_array(to_jsonb(s) - 'seqrelid',
           r.relpersistence, r.relowner, r.relacl, obj_description(r.oid, 'pg_class'))::text
         when w.oid is not null then pg_get_viewdef(w.ev_class) end as signature
  from pg_depend d
    left join pg_constraint k on d.classid = 'pg_constraint'::regclass and k.oid = d.objid
    left join pg_index j on d.classid = 'pg_class'::regclass and j.indexrelid = d.objid
    left join pg_sequence s on d.classid = 'pg_class'::regclass and s.seqrelid = d.objid
    left join pg_class r on r.oid = s.seqrelid
    left join pg_rewrite w on d.classid = 'pg_rewrite'::regclass and w.oid = d.objid
    left join pg_depend o on o.classid = d.classid and o.objid = d.objid and o.deptype = 'i'
    cross join lateral pg_identify_object(coalesce(o.refclassid,d.classid),
      coalesce(o.refobjid,d.objid),coalesce(o.refobjsubid,d.objsubid)) i
  where d.refclassid = 'pg_class'::regclass and d.refobjid = a.attrelid
    and d.refobjsubid = a.attnum and (d.deptype = 'a' or (d.deptype = 'n' and w.rulename = '_RETURN'))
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

const CANDIDATES = `
with markers as (${MARKERS})
select n.nspname, c.relname, a.attname, format_type(a.atttypid,a.atttypmod) as datatype,
  format('%I.%I.%I',n.nspname,c.relname,a.attname) as original,
  ${PUBLIC_PATH} as public_path,
  to_regtype('text') = 'pg_catalog.text'::regtype as builtin_text,
  current_setting('default_table_access_method') = 'heap'
    and not exists(select from pg_event_trigger where evtenabled <> 'D') as ddl,
  exists(select from markers where relname = 'migrations' and inserts) as record_migration,
  exists(select from markers where relname = 'current' and clears) as clear_current,
  exists(select from markers where relname = 'current' and inserts) as record_current,
  case when bool_or(b.blocker like 'view %') then (
    select (ord - 1)::integer from jsonb_array_elements($2::text::jsonb) with ordinality as r(item, ord)
    where item ->> 'kind' = 'table' and item ->> 'schema' = n.nspname and item ->> 'name' = c.relname
      and not exists (select from pg_class old where old.relnamespace = n.oid and old.relname = item ->> 'was')
  ) end as view_rename,
  jsonb_agg(distinct to_jsonb(b)) as blockers
from pg_class c join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid
  cross join lateral (${OBJECTS}) b
where c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped
  and n.nspname !~ '^pg_' and n.nspname not in ('information_schema', $1)
group by n.oid,c.relname,a.attname,a.atttypid,a.atttypmod`;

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
where (b.value ->> 'blocker' not like 'view %' and exists (
  select from jsonb_to_recordset($2::text::jsonb) as r(schema name, name name)
  where r.schema = d.nspname and r.name = d.relname))
  or not exists (select from (${OBJECTS}) owned where to_jsonb(owned) = b.value)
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
  readonly canRecordMigration: boolean;
  readonly canClearCurrent: boolean;
  readonly canRecordCurrent: boolean;
};

// Let Postgres deparse views under Dev's table names. The prefix slots survive rollback.
async function prefixColumns(
  shadow: Session,
  tracking: TrackingSchema,
  declared: readonly Rename[],
  candidates: readonly DriverRow[],
) {
  const indexes = new Set(candidates.map((row) => row["view_rename"]));
  const tables = declared.filter((_, index) => indexes.has(index));
  const renames =
    tables.length === 0 ? [] : appliedRenames(tables, await introspect(shadow, tracking));
  const read = (db: Queryable) =>
    db.query(PREFIX, [JSON.stringify(candidates), JSON.stringify(renames)]);
  return renames.length === 0 ? read(shadow) : withRenames(shadow, renames, read);
}

export async function protectedColumns(
  dev: Queryable,
  shadow: Session,
  tracking: TrackingSchema,
  declared: readonly Rename[],
): Promise<Protection | undefined> {
  const candidates = await dev.query(CANDIDATES, [tracking.name, JSON.stringify(declared)]);
  const [first] = candidates.rows;
  if (first === undefined) return undefined;
  const { rows } = await prefixColumns(shadow, tracking, declared, candidates.rows);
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
  return {
    columns: [...columns.values()],
    context: {
      dev,
      tracking: tracking.name,
      ddl: first["ddl"] === true,
      builtinText: first["builtin_text"] === true,
      publicPath: rows[0]?.["public_path"] === true,
      tables: new Map(),
      dropped: new Set(),
      indexes: new Set(),
    },
    canRecordMigration: first["record_migration"] === true,
    canClearCurrent: first["clear_current"] === true,
    canRecordCurrent: first["record_current"] === true,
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
  proven: boolean,
  filename: string,
): string | undefined {
  if (column.slot !== undefined && name === undefined) return `dropped in ${filename}`;
  if (!proven) return `cannot prove it survives ${filename} on Dev`;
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
  if (pending !== undefined && !protection.canRecordMigration) write = `recording ${pending}`;
  else if (!protection.canClearCurrent) write = "clearing the Current marker";
  else if (current && !protection.canRecordCurrent) write = "recording current.sql";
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
  const survives = await survivesReplay(file.body, context);
  for (const column of columns.splice(0)) {
    const { original, last } = column;
    const name = names.get(original);
    const reason = reasonFor(column, name, survives(original), file.filename);
    if (reason === undefined) {
      column.last = name ?? last;
      columns.push(column);
      continue;
    }
    blocked.push(...refusal(column, reason));
  }
}
