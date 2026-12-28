import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { expectRefusal, protect, useReplayProject } from "./replay-project.test-helper.ts";

const db = useTestDatabase();
const { setup, state, define } = useReplayProject(db);
const replace = "alter table public.users drop column email, add column email text;";
const sequence = "create sequence mine owned by public.users.email;";

async function readSequence() {
  return (
    await db.driver
      .query(`select s.*, c.relpersistence, c.relacl, obj_description(c.oid, 'pg_class')
      from pg_sequences s join pg_class c on c.oid = 'public.mine'::regclass
      where s.sequencename='mine'`)
  ).rows;
}

it.each([
  "alter sequence mine increment by 7;",
  "drop sequence mine; create sequence mine as integer owned by public.users.email;",
  "drop sequence mine; create unlogged sequence mine owned by public.users.email;",
  "comment on sequence mine is 'private';",
  "grant usage on sequence mine to public;",
])("preserves a Dev sequence after %s", async (change) => {
  const generate = await setup(change + "select nextval('mine');", sequence);
  const before = await state();
  const original = await readSequence();
  expectRefusal(await generate([replace]), "sequence public.mine", "dropped in 000002-change.sql");
  expect(await readSequence()).toStrictEqual(original);
  expect(await state()).toStrictEqual(before);
});

it("allows dropping the file's sequence even after Dev used it", async () => {
  const generate = await setup("select nextval('mine');", sequence);
  expect(await generate([replace])).toMatchObject({
    code: 0,
    document: { devDatabase: { kind: "replayed" } },
  });
});

it("does not credit a surviving slot when the prefix changes unqualified ALTER targets", async () => {
  const generate = await setup(
    protect,
    "create table smonn_db.users(id text,email text); set search_path=smonn_db,public;",
  );
  const before = await state();
  expectRefusal(
    await generate(["select 1;", "alter table users drop column email, add column email text;"]),
    "cannot prove it survives 000003-change.sql on Dev",
  );
  expect(await state()).toStrictEqual(before);
});

it.each([
  ["insert on smonn_db.migrations for each row", "recording 000002-change.sql"],
  ["delete on smonn_db.current for each statement", "clearing the Current marker"],
])("checks marker writes after a literal SELECT with a trigger on %s", async (event, reason) => {
  const generate = await setup(
    protect +
      `create function wipe() returns trigger language plpgsql as $$
      begin ${replace} return new; end $$;
      create trigger hook after ${event} execute function wipe();`,
  );
  const before = await state();
  expectRefusal(await generate(["select 1;"]), reason, "column comment 'private'");
  expect(await state()).toStrictEqual(before);
});

it("checks the default evaluated when recording a migration", async () => {
  const generate = await setup(
    protect +
      `create function wipe() returns text language plpgsql as $$
      begin ${replace} return 'ok'; end $$;
      alter table smonn_db.migrations alter column error set default wipe();`,
  );
  const before = await state();
  expectRefusal(await generate(["select 1;"]), "recording 000002-change.sql");
  expect(await state()).toStrictEqual(before);
});

it("checks the Current insert only when replay records Current", async () => {
  const generate = await setup(
    protect +
      `create function wipe() returns trigger language plpgsql as $$
      begin ${replace} return new; end $$;
      create trigger hook after insert on smonn_db.current for each row execute function wipe();`,
  );
  expect(await generate(["select 1;"])).toMatchObject({ code: 0 });
  const before = await state();
  expectRefusal(await generate(["select 1;"], "select 2;"), "recording current.sql");
  expect(await state()).toStrictEqual(before);
});

it.each([
  ["alter table users drop column email;", "id: c.text()"],
  [replace, "id: c.text(), email: c.text()"],
])("reports a dependent view alongside the automatic dependents for %s", async (sql, columns) => {
  const generate = await setup(protect + "create view emails as select email from users;");
  await define(`users: defineTable(c => ({ ${columns} }))`);
  const before = await state();
  expectRefusal(
    await generate([sql]),
    "dropped in 000002-change.sql",
    "view public.emails",
    "table constraint nonempty on public.users",
  );
  expect(await state()).toStrictEqual(before);
});
