import type { Queryable } from "../../runtime/ports/index.ts";

// A plain heap has no routing through views, partitions, inheritance, policies or rules.
const HEAP = `
  c.relkind = 'r' and c.relam = (select oid from pg_am where amname = 'heap')
  and not c.relrowsecurity and not c.relhasrules
  and not exists (select from pg_inherits where c.oid in (inhparent, inhrelid))`;

// The tracking tables use now(), simple btree keys and one self-reference. Even an
// omitted nullable column can run a domain constraint on INSERT.
export const MARKERS: string = `
select c.relname,
  not exists (select from pg_trigger where tgrelid = c.oid and tgtype & 8 <> 0) as clears,
  not exists (
    select from pg_attribute a left join pg_attrdef f on f.adrelid = a.attrelid and f.adnum = a.attnum
    where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and (
      not (a.attname = 'hash' and a.atttypid = 'pg_catalog.text'::regtype
        or a.attname = 'applied_at' and a.atttypid = 'pg_catalog.timestamptz'::regtype
        or c.relname = 'migrations' and (
          a.attname = 'sequence' and a.atttypid = 'pg_catalog.int4'::regtype
          or a.attname in ('filename','previous_hash','status','error') and a.atttypid = 'pg_catalog.text'::regtype))
      or a.attgenerated <> '' or a.attidentity <> ''
      or (f.oid is not null and a.attname in ('applied_at','error')
        and (pg_get_expr(f.adbin,f.adrelid) <> 'now()' or a.attname <> 'applied_at'
          or exists (select from pg_depend where classid = 'pg_attrdef'::regclass
            and objid = f.oid and refclassid <> 'pg_class'::regclass))))
  ) and not exists (
    select from pg_index i join pg_class j on j.oid = i.indexrelid
    where i.indrelid = c.oid and (j.relam <> (select oid from pg_am where amname = 'btree')
      or i.indexprs is not null or i.indpred is not null
      or exists (select from unnest(i.indclass) op where op not in (
        select oid from pg_opclass where opcmethod = j.relam and opcnamespace = 'pg_catalog'::regnamespace
          and opcname in ('int4_ops','text_ops'))))
  ) and not exists (
    select from pg_constraint k where k.conrelid = c.oid and k.contype not in ('p','u','n')
      and not (k.contype = 'f' and k.confrelid = c.oid
        and k.conpfeqop = array['pg_catalog.=(pg_catalog.text,pg_catalog.text)'::regoperator::oid])
  ) and not exists (
    select from pg_trigger where tgrelid = c.oid and tgtype & 4 <> 0 and not tgisinternal
  ) as inserts
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $1 and c.relname in ('migrations','current') and ${HEAP}`;

// UPDATE supplies its value explicitly. Permit the built-in text nonempty check
// only when the expression has no dependency outside its own table.
const TABLE = `
select a.attname, a.atttypid,
  format('%I.%I.%I', n.nspname, c.relname, a.attname) as original,
  not exists (select from pg_trigger where tgrelid = c.oid and tgtype & 16 <> 0)
  and not exists (select from pg_index where indrelid = c.oid)
  and not exists (
    select from pg_constraint k where k.conrelid = c.oid and k.contype <> 'n'
      and not (k.contype = 'c' and pg_get_expr(k.conbin,k.conrelid) ~ '^\\([a-z_][a-z_0-9]* <> ''''::text\\)$'
        and not exists (select from pg_depend where classid = 'pg_constraint'::regclass
          and objid = k.oid and (refclassid <> 'pg_class'::regclass or refobjid <> c.oid)))
  ) as writable
from pg_class c join pg_namespace n on n.oid = c.relnamespace
join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
where n.nspname = $1 and c.relname = $2 and ${HEAP}
  and (n.nspname <> 'public' or pg_table_is_visible(c.oid))
  and not exists (select from pg_attribute g where g.attrelid = c.oid and g.attgenerated <> '')`;

export type ReplayTable = {
  readonly columns: Map<string, { readonly type: number; readonly original?: string }>;
  readonly writable: boolean;
};

export async function replayTable(
  dev: Queryable,
  schema: string,
  table: string,
): Promise<ReplayTable | undefined> {
  const { rows } = await dev.query(TABLE, [schema, table]);
  if (rows.length === 0) return undefined;
  return {
    columns: new Map(
      rows.map((row) => [
        String(row["attname"]),
        {
          type: Number(row["atttypid"]),
          original: String(row["original"]),
        },
      ]),
    ),
    writable: rows[0]!["writable"] === true,
  };
}
