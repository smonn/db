import type { Rename } from "../catalog/index.ts";
import { renameSql, type Scan } from "../diff/index.ts";
import type { RollbackTransaction } from "./rollback.ts";

/**
 * The objects that block the planned drops and retypes, one row per target and blocker, named by
 * `pg_identify_object`, which ignores `lc_messages` (ADR-0025). `$1` holds the scans as JSON.
 *
 * Drops share one transitive walk (#372): only `n` edges block, an object reached through any
 * other edge drops with its owner, and a dependent of one drop that another drop removes is no
 * blocker, as in a multi-object `DROP`. The walk skips a generation expression the plan drops
 * first, so the column it belongs to stays. A column the plan retypes stops depending on a type it
 * drops, so the walk stops there and leaves its dependents to the retype. A retype reads the
 * column's direct dependents of the kinds `ALTER COLUMN ... TYPE` refuses, reported as their
 * owner (a view for its rule, a column for its generation expression), unless a planned drop
 * removes them or they are a generation expression the plan drops first.
 * A column the plan drops and adds back walks as a drop, and also blocks on its automatic
 * dependents, such as a CHECK constraint, which would drop with it and not come back, unless the
 * plan drops them itself. Inheritance (`pg_inherits`) is left to verification.
 */
const BLOCKERS = `
with recursive
planned as (
  select t.walk, a.classid, a.objid, a.objsubid
  from jsonb_to_recordset($1::text::jsonb) as t(walk text, type text, names text[], args text[])
    cross join lateral pg_get_object_address(t.type, t.names, t.args) a
),
dropped as (select classid, objid, objsubid from planned where walk in ('drop', 'rebuild')),
rebuilt as (select classid, objid, objsubid from planned where walk = 'rebuild'),
retyped as (select classid, objid, objsubid from planned where walk = 'retype'),
removed as (select classid, objid from planned where walk = 'remove'),
closure(root_classid, root_objid, root_objsubid, classid, objid, objsubid) as (
  select classid, objid, objsubid, classid, objid, objsubid from dropped
  union
  select c.root_classid, c.root_objid, c.root_objsubid, x.classid, x.objid, x.objsubid
  from closure c cross join lateral (
    -- dependents of the node; a whole object covers its columns
    select d.classid, d.objid, d.objsubid from pg_depend d
    where d.refclassid = c.classid and d.refobjid = c.objid
      and (c.objsubid = 0 or d.refobjsubid = c.objsubid)
    union all
    -- the owner of an internally dependent node, which Postgres drops instead
    select d.refclassid, d.refobjid, d.refobjsubid from pg_depend d
    where d.classid = c.classid and d.objid = c.objid
      and (c.objsubid = 0 or d.objsubid = c.objsubid) and d.deptype = 'i'
  ) x
  -- a retyped column stays, so its dependents block only the retype
  where not exists (
    select from retyped t
    where t.classid = c.classid and t.objid = c.objid and t.objsubid = c.objsubid)
    -- a generation expression the plan drops first
    and not exists (select from removed m where m.classid = x.classid and m.objid = x.objid)
),
nodes as (select distinct classid, objid, objsubid from closure),
drop_blockers as (
  select distinct c.* from closure c
  where not exists (
      select from dropped t
      where t.classid = c.classid and t.objid = c.objid
        and (t.objsubid = 0 or t.objsubid = c.objsubid))
    and not exists (
      select from retyped t
      where t.classid = c.classid and t.objid = c.objid and t.objsubid = c.objsubid)
    -- a column is part of its table when the table is in the closure too
    and not (c.objsubid > 0 and exists (
      select from nodes w where w.classid = c.classid and w.objid = c.objid and w.objsubid = 0))
    -- reached through any edge but a normal one: dropped with its owner
    and not exists (
      select from pg_depend e
        join nodes r on r.classid = e.refclassid and r.objid = e.refobjid
          and (r.objsubid = 0 or r.objsubid = e.refobjsubid)
      where e.classid = c.classid and e.objid = c.objid
        and (c.objsubid = 0 or e.objsubid = c.objsubid)
        and not (e.refclassid = e.classid and e.refobjid = e.objid)
        and e.deptype <> 'n')
),
retype_blockers as (
  select distinct r.classid as root_classid, r.objid as root_objid, r.objsubid as root_objsubid,
    coalesce(o.refclassid, d.classid) as classid, coalesce(o.refobjid, d.objid) as objid,
    coalesce(o.refobjsubid, d.objsubid) as objsubid
  from retyped r
    join pg_depend d on d.refclassid = r.classid and d.refobjid = r.objid
      and d.refobjsubid = r.objsubid
    left join pg_depend o on o.classid = d.classid and o.objid = d.objid and o.deptype = 'i'
  where d.classid in ('pg_rewrite'::regclass, 'pg_proc'::regclass, 'pg_trigger'::regclass,
      'pg_policy'::regclass, 'pg_publication_rel'::regclass, 'pg_attrdef'::regclass)
    -- the column's own default or generation expression
    and not exists (
      select from pg_attrdef a
      where d.classid = 'pg_attrdef'::regclass and a.oid = d.objid
        and a.adrelid = r.objid and a.adnum = r.objsubid)
    -- a generation expression the plan drops before it retypes
    and not exists (select from removed m where m.classid = d.classid and m.objid = d.objid)
),
rebuild_blockers as (
  select distinct r.classid as root_classid, r.objid as root_objid, r.objsubid as root_objsubid,
    coalesce(o.refclassid, d.classid) as classid, coalesce(o.refobjid, d.objid) as objid,
    coalesce(o.refobjsubid, d.objsubid) as objsubid
  from rebuilt r
    join pg_depend d on d.refclassid = r.classid and d.refobjid = r.objid
      and d.refobjsubid = r.objsubid and d.deptype = 'a'
    left join pg_depend o on o.classid = d.classid and o.objid = d.objid and o.deptype = 'i'
  -- the column's own default and NOT NULL, which the Definition models
  where not exists (
      select from pg_attrdef a
      where d.classid = 'pg_attrdef'::regclass and a.oid = d.objid
        and a.adrelid = r.objid and a.adnum = r.objsubid)
    and not exists (
      select from pg_constraint k
      where d.classid = 'pg_constraint'::regclass and k.oid = d.objid and k.contype = 'n')
    and not exists (
      select from dropped t
      where t.classid = coalesce(o.refclassid, d.classid) and t.objid = coalesce(o.refobjid, d.objid)
        and (t.objsubid = 0 or t.objsubid = coalesce(o.refobjsubid, d.objsubid)))
),
blockers as (
  -- a view's column changes only with its view, so it blocks as the view
  select distinct 'drop' as walk, b.root_classid, b.root_objid, b.root_objsubid, b.classid,
    b.objid, case when v.oid is null then b.objsubid else 0 end as objsubid
  from drop_blockers b
    left join pg_class v on b.classid = 'pg_class'::regclass and v.oid = b.objid
      and v.relkind in ('v', 'm')
  union all
  select 'rebuild', b.* from rebuild_blockers b
  union all
  select 'retype', b.* from retype_blockers b
  -- a node of a drop's closure that blocks nothing drops before the retype
  where not exists (
    select from nodes n
    where n.classid = b.classid and n.objid = b.objid
      and (n.objsubid = 0 or n.objsubid = b.objsubid)
      and not exists (
        select from drop_blockers k
        where k.classid = n.classid and k.objid = n.objid and k.objsubid = n.objsubid))
)
select b.walk, t.type as target_type, t.identity as target, i.type, i.identity
from blockers b
  cross join lateral pg_identify_object(b.root_classid, b.root_objid, b.root_objsubid) t
  cross join lateral pg_identify_object(b.classid, b.objid, b.objsubid) i
order by 1, 2, 3, 4, 5`;

/**
 * What a rebuilt column loses that no `pg_depend` edge records: its column-level grants
 * (`pg_attribute.attacl`, one row per role) and its comment (`pg_description`). The owner's own
 * entry is no grant. Rows shaped like `BLOCKERS`'s, so the message names them as it does a blocker.
 */
const RETAINED = `
with planned as (
  select a.classid, a.objid, a.objsubid
  from jsonb_to_recordset($1::text::jsonb) as t(walk text, type text, names text[], args text[])
    cross join lateral pg_get_object_address(t.type, t.names, t.args) a
  where t.walk = 'rebuild' and t.type = 'table column'
),
retained as (
  select p.classid, p.objid, p.objsubid, 'column grant' as type,
    (select string_agg(upper(x.privilege_type), ', ' order by x.privilege_type)
      from aclexplode(a.attacl) x where x.grantee = g.grantee) || ' to ' ||
      case when g.grantee = 0 then 'PUBLIC' else g.grantee::regrole::text end as identity
  from planned p
    join pg_attribute a on a.attrelid = p.objid and a.attnum = p.objsubid
    join pg_class c on c.oid = a.attrelid
    cross join lateral (
      select distinct x.grantee from aclexplode(a.attacl) x where x.grantee <> c.relowner) g
  union all
  select p.classid, p.objid, p.objsubid, 'column comment', quote_literal(d.description)
  from planned p
    join pg_description d on d.classoid = p.classid and d.objoid = p.objid
      and d.objsubid = p.objsubid
)
select 'rebuild' as walk, t.type as target_type, t.identity as target, r.type, r.identity
from retained r
  cross join lateral pg_identify_object(r.classid, r.objid, r.objsubid) t
order by 1, 2, 3, 4, 5`;

const SCAN = `
select * from (${BLOCKERS}) as blocked
union all
select * from (${RETAINED}) as retained
order by 1, 2, 3, 4, 5`;

const VERBS: Readonly<Record<string, string>> = {
  drop: "drops",
  rebuild: "rebuilds",
  retype: "retypes",
};

/** Who the blocker message blames, and the fix it gives. */
export type BlockerWording = { readonly subject: string; readonly fix: string };

const SHADOW_WORDING: BlockerWording = {
  subject: "Unmodeled objects block what the Current migration drops or retypes",
  fix: "Hand edit the Current migration to drop or change each one before the statement it blocks.",
};

/** The catch-up applies files the user can't edit, so the fix is on the Dev database; a reset wipes the blockers (ADR-0005). */
export const DEV_WORDING: BlockerWording = {
  subject: "Unmodeled objects on the Dev database block what the catch-up drops or retypes",
  fix: "Drop or change each one on the Dev database, then rerun generate, or run smonndb reset, which discards them.",
};

/** One object in the way of a drop or retype, named as the message names it. */
export type Blocker = {
  /** What the plan changes, such as `table column public.t.c, which it drops`. */
  readonly target: string;
  /** The object in the way, such as `view public.v`. */
  readonly blocker: string;
};

/**
 * Every object that blocks a drop or retype in `scans`, in the order the message lists them.
 * `scans` name objects as `renames` leave them, so it runs those, then the `rename` scans, first:
 * `tx` is a transaction that rolls back.
 */
export async function blockersOf(
  tx: RollbackTransaction,
  renames: readonly Rename[],
  scans: readonly Scan[],
): Promise<readonly Blocker[]> {
  const objects = scans.flatMap((scan) =>
    scan.walk === "rename" ? [] : [{ walk: scan.walk, ...scan.object }],
  );
  if (objects.length === 0) return [];
  const asides = scans.flatMap((scan) => (scan.walk === "rename" ? [scan.sql] : []));
  const first = [...renames.map((rename) => renameSql(rename)), ...asides];
  if (first.length > 0) await tx.execute(first.join(""));
  const { rows } = await tx.query(SCAN, [JSON.stringify(objects)]);
  return rows.map((row) => ({
    target: `${String(row["target_type"])} ${String(row["target"])}, which it ${VERBS[String(row["walk"])]}`,
    blocker: `${String(row["type"])} ${String(row["identity"])}`,
  }));
}

/** `blockers` as a refusal message, or `undefined` when there are none. */
export function blockerMessage(
  blockers: readonly Blocker[],
  wording: BlockerWording = SHADOW_WORDING,
): string | undefined {
  if (blockers.length === 0) return undefined;
  const targets = new Map<string, string[]>();
  for (const { target, blocker } of blockers) {
    const named = targets.get(target) ?? [];
    named.push(blocker);
    targets.set(target, named);
  }
  const lines = [...targets].map(
    ([target, named]) => `  ${target}:\n${named.map((blocker) => `    ${blocker}`).join("\n")}`,
  );
  return `${wording.subject}:\n${lines.join("\n")}\nGenerate never uses CASCADE or alters an Unmodeled object. ${wording.fix}`;
}

/**
 * Every object that blocks a drop or retype in `scans`, as a message, or `undefined` when none
 * does. Reads the Shadow, so it sees the Unmodeled objects verification would meet (ADR-0025).
 */
export async function unmodeledBlockers(
  shadow: RollbackTransaction,
  renames: readonly Rename[],
  scans: readonly Scan[],
): Promise<string | undefined> {
  return blockerMessage(await blockersOf(shadow, renames, scans));
}
