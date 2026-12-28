import { describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { useReplayProject } from "./replay-project.test-helper.ts";

const db = useTestDatabase();
const { setup, state, define } = useReplayProject(db);
const drop = "alter table public.users drop column email;";
const add = "alter table public.users add column email text;";
const objects = [
  {
    sql: "alter table public.users add constraint nonempty check (email <> '');",
    name: "table constraint nonempty on public.users",
  },
  { sql: "comment on column public.users.email is 'private';", name: "column comment 'private'" },
  { sql: "grant select (email) on public.users to public;", name: "column grant SELECT to PUBLIC" },
];

function expectBlocked(result: { code: number; document: unknown }, ...details: string[]) {
  expect(result).toMatchObject({
    code: 1,
    document: { ok: false, error: { code: "unmodeled_blocker" } },
  });
  for (const detail of details) {
    expect(result.document).toHaveProperty("error.message", expect.stringContaining(detail));
  }
}

describe.each(objects)("Dev-only $name", ({ sql, name }) => {
  it.each([
    { source: "one file", files: [drop + add], file: "000002-change.sql" },
    { source: "two files", files: [drop, add], file: "000002-change.sql" },
    { source: "hand edit", files: [], current: drop + add, file: "current.sql" },
  ])("refuses replacement in $source before changing Dev", async ({ files, current, file }) => {
    const generate = await setup(sql);
    const before = await state();

    const result = await generate(files, current);

    expectBlocked(result, "public.users.email", name, file);
    expect(await state()).toStrictEqual(before);
  });
});

const protect = objects.map((o) => o.sql).join("");
const names = objects.map((o) => o.name);
const move =
  "alter table users rename column email to tmp; alter table users add column email text; update users set email=tmp;";
const local =
  "alter table users add column local text; comment on column users.local is 'private';";

it.each([
  {
    drift: local,
    address: "public.users.local",
    sql: "alter table public.users drop column if exists local;",
  },
  {
    drift: protect,
    address: "public.users.email",
    sql: `do $$ begin
    if exists(select from public.users) then alter table public.users drop column email; end if;
  end $$;`,
  },
])(
  "reports uncertain survival of $address even when Shadow loses nothing",
  async ({ drift, address, sql }) => {
    const generate = await setup(drift);
    const before = await state();
    const result = await generate(["select 1;", sql]);
    expectBlocked(
      result,
      address,
      "column comment 'private'",
      "cannot prove it survives 000003-change.sql on Dev",
    );
    expect(await state()).toStrictEqual(before);
  },
);

it.each(["select 1;", "update public.users set id=$$new$$;", "update public.users set id='new';"])(
  "keeps an unrelated Dev-only column across %s",
  async (sql) => {
    const generate = await setup(local);
    expect(await generate([sql])).toMatchObject({
      code: 0,
      document: { devDatabase: { kind: "replayed" } },
    });
  },
);

it("names the original and last observed column when Current drops the renamed slot", async () => {
  const generate = await setup(protect);
  const before = await state();
  const result = await generate(
    [move, "alter table users rename column tmp to prior;"],
    "alter table users drop column prior;",
  );
  expectBlocked(
    result,
    "public.users.email (last seen as public.users.prior), dropped in current.sql",
    ...names,
  );
  expect(await state()).toStrictEqual(before);
});

it("allows a live original beside its namesake", async () => {
  const generate = await setup(protect);
  expect(await generate([move], "alter table users rename column tmp to old_email;")).toMatchObject(
    { code: 0, document: { devDatabase: { kind: "replayed" } } },
  );
  expect((await db.driver.query("select old_email, email from users")).rows).toStrictEqual([
    { old_email: "secret", email: "secret" },
  ]);
});

it("allows replacing a column with only file-owned objects", async () => {
  const generate = await setup("", protect);
  expect(await generate([drop + add])).toMatchObject({
    code: 0,
    document: { devDatabase: { kind: "replayed" } },
  });
});

it.each([
  "alter table users rename to people; create table users(id text,mail text);",
  "create table people(id text,mail text);",
  "",
])(
  "protects the original address when a hand edit only partly follows rename markers (%s)",
  async (tail) => {
    const generate = await setup(protect);
    await define(`
  people: defineTable(c => ({ id: c.text(), mail: c.text().renamedFrom("email") }), () => ({ renamedFrom: "users" })),
  users: defineTable(c => ({ id: c.text(), mail: c.text() }))`);
    const before = await state();
    const result = await generate(
      [],
      drop + add + "alter table users rename column email to mail;" + tail,
    );
    expectBlocked(result, "public.users.email, dropped in current.sql", ...names);
    expect(await state()).toStrictEqual(before);
  },
);

it("reports the blocker when Current drops a column and completes the table rename", async () => {
  const generate = await setup(objects[1]!.sql);
  await define(`
  people: defineTable(c => ({ id: c.text() }), () => ({ renamedFrom: "users" }))`);
  const before = await state();

  const result = await generate([], drop + "alter table public.users rename to people;");

  expectBlocked(result, "public.users.email, dropped in current.sql", "column comment 'private'");
  expect(await state()).toStrictEqual(before);
});

it("allows a file-owned view to be dropped when Dev already has the renamed table", async () => {
  const generate = await setup(
    "alter table public.users rename to people;",
    "create table public.audit(id text, email text); create view public.audit_view as select email from public.audit;",
  );
  await define(`
  people: defineTable(c => ({ id: c.text(), email: c.text() }), () => ({ renamedFrom: "users" })),
  audit: defineTable(c => ({ id: c.text() }))`);

  const result = await generate(
    [],
    "alter table if exists public.users rename to people; drop view public.audit_view; alter table public.audit drop column email;",
  );

  expect(result).toMatchObject({ code: 0, document: { devDatabase: { kind: "replayed" } } });
  expect(
    (await db.driver.query("select to_regclass('public.audit_view') as view")).rows,
  ).toStrictEqual([{ view: null }]);
});

async function dropRenamedView(committed: string, drift: string) {
  const generate = await setup(
    "alter table public.users rename to people;" + drift,
    "create view public.emails as select email from public.users;" + committed,
  );
  await define(`people: defineTable(c => ({ id: c.text() }), () => ({ renamedFrom: "users" }))`);

  return generate(
    [],
    "alter table if exists public.users rename to people; drop view public.emails; alter table public.people drop column email;",
  );
}

it("limits the renamed view exemption to the view, even on the same column", async () => {
  const result = await dropRenamedView("comment on column public.users.email is 'private';", "");

  expectBlocked(result, "public.people.email, dropped in current.sql", "column comment 'private'");
  expect(result.document).toHaveProperty(
    "error.message",
    expect.not.stringContaining("view public.emails"),
  );
});

it("protects a changed view on the original slot after Dev renamed its table", async () => {
  const result = await dropRenamedView(
    "",
    "create or replace view public.emails as select email from public.people where email is not null;",
  );

  expectBlocked(result, "public.people.email, dropped in current.sql", "view public.emails");
  expect((await db.driver.query("select * from public.emails")).rows).toStrictEqual([
    { email: "secret" },
  ]);
});

it("sees the new relation even when the replacement has the original slot number", async () => {
  const generate = await setup(protect);
  const before = await state();
  const result = await generate([
    "drop table public.users; create table public.users(id text,email text);",
  ]);
  expectBlocked(result, "public.users.email, dropped in 000002-change.sql", ...names);
  expect(await state()).toStrictEqual(before);
});

it("reports a changed CHECK even when a file created its namesake", async () => {
  const generate = await setup(
    "alter table users drop constraint nonempty;" + objects[0]!.sql,
    "alter table users add constraint nonempty check (length(email)>1);",
  );
  const before = await state();
  const result = await generate([drop + add]);
  expectBlocked(result, objects[0]!.name);
  expect(await state()).toStrictEqual(before);
});

it.each([
  {
    trigger: `create function wipe() returns trigger language plpgsql as $$
      begin alter table users drop column email; return null; end $$;
      create trigger wipe after update on audit for each statement execute function wipe();`,
    sql: "update audit set id=id;",
  },
  {
    trigger: `create function wipe() returns event_trigger language plpgsql as $$
      begin alter table users drop column email; end $$;
      create event trigger wipe on ddl_command_end when tag in ('CREATE TABLE') execute function wipe();`,
    sql: "create table more(id text);",
  },
])("refuses $sql when a Dev trigger can drop the column", async ({ trigger, sql }) => {
  const generate = await setup(protect + trigger, "create table audit(id text);");
  const before = await state();
  const result = await generate([], sql);
  expectBlocked(
    result,
    "public.users.email",
    "cannot prove it survives current.sql on Dev",
    ...names,
  );
  expect(await state()).toStrictEqual(before);
});
