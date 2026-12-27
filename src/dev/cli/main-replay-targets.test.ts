import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { expectRefusal, protect, useReplayProject } from "./replay-project.test-helper.ts";

const db = useTestDatabase();
const { setup, state, define } = useReplayProject(db);
const wipe = `create function wipe() returns pg_catalog.text language plpgsql as $$
  begin alter table public.users drop column email, add column email pg_catalog.text;
  return 'ok'; end $$;`;
const audit = "create table public.audit(id text); insert into public.audit values ('a');";
const update = "update public.audit set id='new';";

it("refuses a quoted type whose name resembles a built-in keyword", async () => {
  const generate = await setup(
    protect + wipe + 'alter domain public."integer" set default length(wipe());',
    audit + 'create domain public."integer" as int;',
  );
  const before = await state();
  expectRefusal(
    await generate([], 'alter table public.audit add column note "integer";'),
    "current.sql",
  );
  expect(await state()).toStrictEqual(before);
});

it("uses the Dev target's effects after a rename", async () => {
  const generate = await setup(
    protect + wipe + "alter table audit add constraint valid check(wipe()='ok') not valid;",
    audit,
  );
  const before = await state();
  expectRefusal(
    await generate(["alter table public.audit rename to log;"], "update public.log set id='new';"),
    "cannot prove it survives current.sql on Dev",
  );
  expect(await state()).toStrictEqual(before);
});

it("does not treat a SQL value keyword as a same-named text column", async () => {
  const generate = await setup(
    protect,
    audit + 'alter table audit add column "current_user" text;',
  );
  const before = await state();
  expectRefusal(await generate([], "update public.audit set id=current_user;"), "current.sql");
  expect(await state()).toStrictEqual(before);
});

it.each([
  { table: "migrations", column: "error", file: "000002-change.sql", files: ["select 1;"] },
  { table: "current", column: "hash", file: "current.sql", files: [], current: "select 1;" },
])(
  "checks domain constraints when inserting into $table",
  async ({ table, column, file, files, current }) => {
    const generate = await setup(
      protect +
        wipe +
        `create domain checked_text as text;
      alter table smonn_db.${table} alter column ${column} type checked_text;
      alter domain checked_text add constraint tests check(wipe()='ok') not valid;`,
    );
    const before = await state();
    expectRefusal(await generate(files, current), `recording ${file}`, "column comment 'private'");
    expect(await state()).toStrictEqual(before);
  },
);

it.each([
  { file: "current.sql", files: [], current: update },
  { file: "000002-change.sql", files: [update] },
])("checks Dev view predicates for UPDATE in $file", async ({ file, files, current }) => {
  await define(`users: defineTable(c => ({ id: c.text(), email: c.text() })),
    audit: defineTable(c => ({ id: c.text() }))`);
  const generate = await setup(
    protect +
      wipe +
      `
    alter table audit rename to underlying;
    create view audit as select id from underlying where wipe()='ok';`,
    audit,
  );
  const before = await state();
  expectRefusal(await generate(files, current), file, "column comment 'private'");
  expect(await state()).toStrictEqual(before);
  expect((await db.driver.query("select id from underlying")).rows).toStrictEqual([{ id: "a" }]);
});

it("allows a literal UPDATE despite a domain default on another table", async () => {
  await define(`users: defineTable(c => ({ id: c.text(), email: c.text() })),
    audit: defineTable(c => ({ id: c.text() }))`);
  const generate = await setup(
    protect +
      `
    create domain other_num as integer default 1;
    create table unrelated(n other_num);`,
    audit,
  );
  expect(await generate([update])).toMatchObject({
    code: 0,
    document: { devDatabase: { kind: "replayed" } },
  });
  expect((await db.driver.query("select id from audit")).rows).toStrictEqual([{ id: "new" }]);
});

const addNote = "alter table public.audit add column note text;";

async function shadowedText() {
  await define(`users: defineTable(c => ({ id: c.text(), email: c.text() })),
    audit: defineTable(c => ({ id: c.text(), note: c.text() }))`);
  return setup(
    protect + wipe + "create domain public.text as pg_catalog.text default wipe();",
    audit,
  );
}

it("allows an ALTER that resolves text to the built-in type", async () => {
  const generate = await shadowedText();
  expect(await generate([addNote])).toMatchObject({ code: 0 });
});

it("refuses an ALTER that resolves text to a Dev domain", async () => {
  const generate = await shadowedText();
  const before = await state();
  const database = `alter database "${db.name}"`;
  await db.driver.execute(database + " set search_path=public,pg_catalog");
  try {
    expectRefusal(await generate([addNote]), "cannot prove it survives 000002-change.sql on Dev");
    expect(await state()).toStrictEqual(before);
  } finally {
    await db.driver.execute(database + " reset search_path");
  }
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
  const generate = await setup(protect + wipe + `${change};`, audit);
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
