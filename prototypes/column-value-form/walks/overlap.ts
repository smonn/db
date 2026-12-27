// PROTOTYPE, never merged. Adds `&&` (array overlap) through both variants, and checks which indexes `includes` can use.
import { sides } from "../b-by-rule/index.ts";
import { valueForm } from "../a-by-kind/index.ts";
import { withBench } from "../harness.ts";
import { kinds, tables } from "../kinds.ts";
import { columnIdentifier } from "../../../src/runtime/query/refs.ts";
import { fragment } from "../../../src/runtime/sql/index.ts";
await withBench(async (bench) => {
  let [ok, bad] = [0, 0];
  for (const kind of kinds.filter((k) => k.sqlClass.endsWith("[]") && !k.forged)) {
    const source = { table: tables.t, key: kind.key, alias: "t" };
    const col = columnIdentifier(tables.t, kind.key);
    for (const sample of kind.samples) {
      const [l, r] = sides({ source, sql: col }, "value", sample.value);
      const b = fragment`select id from public.t where ${l} && ${r} order by id`.toSql();
      const a =
        fragment`select id from public.t where ${valueForm(source).compare(col, "&&" as "=", sample.value)} order by id`.toSql();
      if (a.text !== b.text) console.log("differ", a.text, b.text);
      const want = await bench.raw(
        `select id from public.t where (${col.toSql().text})::${kind.baseType} && (${sample.sql})::${kind.baseType} order by id`,
      );
      for (const mode of ["stale", "loaded", "infer"] as const) {
        const got = await bench.drivers[mode].query(b.text, b.params).then(
          (x) => JSON.stringify(x.rows),
          (e: Error) => e.message,
        );
        if (got === JSON.stringify([...want])) ok += 1;
        else {
          bad += 1;
          console.log(kind.key, mode, got, b.text);
        }
      }
    }
  }
  console.log({ ok, bad });
  // Does the #1011 cast cost an index? No array index serves `= any(column)` to begin with.
  await bench.raw("create index on public.t using gin (enum_array)");
  for (const p of [
    "'sad' = any(enum_array)",
    "enum_array && '{sad}'",
    "'sad' = any(dom_enum_array::type_lib.mood[])",
  ])
    console.log(
      p,
      (await bench.raw(`explain select id from public.t where ${p}`)).map((r) => r["QUERY PLAN"]),
    );
  await bench.raw("create index on public.t using gin (dom_enum_array)").then(
    () => console.log("gin on dom_enum[] ok"),
    (e: Error) => console.log("gin on dom_enum[]:", e.message),
  );
  await bench.raw("create index on public.t (dom_enum_array)").then(
    () => console.log("btree on dom_enum[] ok"),
    (e: Error) => console.log("btree on dom_enum[]:", e.message),
  );
  // enable_seqscan persists on the single raw connection.
  await bench.raw("set enable_seqscan = off");
  for (const p of [
    "'sad' = any(enum_array)",
    "enum_array && '{sad}'",
    "'sad' = any(dom_enum_array::type_lib.mood[])",
  ])
    console.log(
      "no seqscan:",
      p,
      (await bench.raw(`explain select id from public.t where ${p}`)).map((r) => r["QUERY PLAN"]),
    );
});
