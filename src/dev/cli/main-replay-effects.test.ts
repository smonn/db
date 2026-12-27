import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { useReplayProject } from "./replay-project.test-helper.ts";

const db = useTestDatabase();
const { setup, state, define } = useReplayProject(db);
const protect = `
  comment on column public.users.email is 'private';
  grant select(email) on public.users to public;
  alter table public.users add constraint nonempty check (email <> '');`;
const replace = "alter table public.users drop column email, add column email text;";
const sequence = "create sequence mine owned by public.users.email;";

async function readSequence() {
  return (await db.driver.query("select * from pg_sequences where sequencename='mine'")).rows;
}

function expectRefusal(result: { code: number; document: unknown }, ...details: string[]) {
  expect(result).toMatchObject({
    code: 1,
    document: { ok: false, error: { code: "unmodeled_blocker" } },
  });
  for (const detail of ["public.users.email", ...details]) {
    expect(result.document).toHaveProperty("error.message", expect.stringContaining(detail));
  }
}

it.each([
  "alter sequence mine increment by 7;",
  "drop sequence mine; create sequence mine as integer owned by public.users.email;",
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

it("reports a dependent view alongside the column's automatic dependents", async () => {
  const generate = await setup(protect + "create view emails as select email from users;");
  await define("users: defineTable(c => ({ id: c.text() }))");
  const before = await state();
  expectRefusal(
    await generate(["alter table users drop column email;"]),
    "dropped in 000002-change.sql",
    "view public.emails",
    "table constraint nonempty on public.users",
  );
  expect(await state()).toStrictEqual(before);
});

it.each([
  [
    "create domain audit_text as text default wipe(); alter table audit alter column id type audit_text",
    "default",
  ],
  ["alter table audit alter column id set default wipe()", "default"],
  ["alter table audit add constraint valid check (wipe() = 'ok') not valid", "'new'"],
])("refuses UPDATE after Dev runs %s", async (change, value) => {
  await define(`users: defineTable(c => ({ id: c.text(), email: c.text() })),
    audit: defineTable(c => ({ id: c.text() }))`);
  const generate = await setup(
    protect +
      `create function wipe() returns text language plpgsql as $$
      begin ${replace} return 'ok'; end $$; ${change};`,
    "create table audit(id text); insert into audit values ('a');",
  );
  const before = await state();
  expectRefusal(
    await generate(["select 1;", `update audit set id=${value};`]),
    "cannot prove it survives 000003-change.sql on Dev",
    "column comment 'private'",
    "column grant SELECT to PUBLIC",
    "table constraint nonempty on public.users",
  );
  expect(await state()).toStrictEqual(before);
});
