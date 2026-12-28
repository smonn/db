import { expect, it } from "vitest";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";
import { survivesReplay, type ReplayContext } from "./replay-sql.ts";

const TEXT = 25;
const INTEGER = 23;

function proofContext(): ReplayContext {
  const columns = new Map([
    ["id", { type: INTEGER, original: "public.audit.id" }],
    ["note", { type: TEXT, original: "public.audit.note" }],
  ]);
  return {
    dev: emptyDatabase(),
    tracking: "smonn_db",
    ddl: true,
    builtinText: true,
    publicPath: true,
    tables: new Map([["public.audit", { columns, writable: true }]]),
    dropped: new Set(),
    indexes: new Set(),
  };
}

it.each([
  ["; -- next statement\n SELECT 42;", true],
  ["set transaction read only; select 1", true],
  ["set transaction read write; reset default_transaction_read_only", true],
  ["explain select 1", false],
  ["select 1 from audit", false],
  ['select 1 "row count"', false],
  ["select 1; select current_date", false],
])("checks the whole statement in %s", async (sql, expected) => {
  const survives = await survivesReplay(sql, proofContext());

  expect(survives("public.audit.id")).toBe(expected);
});

it.each([
  ["create table notes (body text)", { ddl: false }, false],
  ["create table smonn_db.notes (body text)", {}, false],
  ["create table notes (body text)", { publicPath: false }, false],
  ["create table public.notes (body text)", { publicPath: false }, true],
  ["create table notes (body text)", { builtinText: false }, false],
  ["alter table audit add column body text", { builtinText: false }, false],
  ["alter table audit add column score integer", { builtinText: false }, true],
])("checks %s against %j", async (sql, flags, expected) => {
  const survives = await survivesReplay(sql, { ...proofContext(), ...flags });

  expect(survives("public.audit.id")).toBe(expected);
});

it("records a new text table without reusing Dev metadata for it", async () => {
  const context = proofContext();
  const survives = await survivesReplay(
    "create table notes (title text, body text, author text);",
    context,
  );

  expect(survives("public.audit.id")).toBe(true);
  expect(context.tables.has("public.notes")).toBe(true);
  expect(context.tables.get("public.notes")).toBeUndefined();
});

it.each([
  "create schema archive create table archive.notes (body text)",
  "create table notes as select * from read_notes() as entries (body text)",
  "create table notes as select body from read_notes() as entries (body text)",
  "create table notes (body text) tablespace pg_default",
  `create table ${"a".repeat(63)}1 (body text)`,
  'alter table audit add column score "integer"',
  "alter table logs rename to entries",
  "alter table audit rename column title to heading",
  "alter table audit add column score integer, rename to entries",
  "alter table audit rename to entries, add column score integer",
  "alter table audit add column score integer, rename column note to body",
  "alter table audit rename column note to body, add column score integer",
  "create index by_id on audit using btree (id)",
  "create index by_id on audit (id) include (note)",
  "create index by_title on audit (title)",
  "create index by_note on audit (note)",
  "drop index by_id",
])("leaves survival unproven for %s", async (sql) => {
  const survives = await survivesReplay(sql, proofContext());

  expect(survives("public.audit.id")).toBe(false);
});

it("follows the original Dev column through table and column renames until a drop", async () => {
  const message = { attname: "message", atttypid: TEXT, original: "public.logs.message" };
  const context = proofContext();
  context.dev.query = (_, params) => {
    expect(params).toStrictEqual(["public", "logs"]);
    return Promise.resolve({ rows: [message], count: 1 });
  };
  const survives = await survivesReplay(
    `alter table logs rename to entries;
     alter table entries rename column message to body;
     alter table entries drop column body;`,
    context,
  );

  expect(survives("public.logs.message")).toBe(false);
  expect(survives("public.audit.id")).toBe(true);
  expect(context.tables.get("public.logs")).toBeUndefined();
  expect(context.tables.get("public.entries")?.columns.size).toBe(0);
});

it("keeps a replacement distinct from the original and indexes its new type", async () => {
  const context = proofContext();
  const survives = await survivesReplay(
    `alter table audit drop column note, add column note integer;
     create index "by_note" on "public"."audit" ("note");`,
    context,
  );

  expect(survives("public.audit.note")).toBe(false);
  expect(survives("public.audit.id")).toBe(true);
  expect(context.indexes).toStrictEqual(new Set(["public.by_note"]));
});

it("drops a replayed column without recording another original", async () => {
  const context = proofContext();
  const added = await survivesReplay("alter table audit add column label text", context);

  expect(added("public.audit.id")).toBe(true);
  expect(context.tables.get("public.audit")?.columns.get("label")).toStrictEqual({ type: TEXT });

  const dropped = await survivesReplay("alter table audit drop column label", context);
  expect(dropped("public.audit.id")).toBe(true);
  expect(context.dropped.size).toBe(0);
});

it("leaves survival unproven when Dev has no matching column to drop", async () => {
  const context = proofContext();
  const survives = await survivesReplay("alter table audit drop column label", context);

  expect(survives("public.audit.id")).toBe(false);
  expect(context.dropped.size).toBe(0);
});

it.each([
  ["drop index by_id", true],
  ["drop index by_id cascade", false],
])("only consumes the replayed index for a plain drop in %s", async (sql, expected) => {
  const context = proofContext();
  const survives = await survivesReplay(`create index by_id on audit (id); ${sql}`, context);

  expect(survives("public.audit.id")).toBe(expected);
  expect(context.indexes.has("public.by_id")).toBe(!expected);
});

function updateProofContext(columns: Readonly<Record<string, number>>): ReplayContext {
  return {
    dev: {
      ...emptyDatabase(),
      query: () => Promise.resolve({ rows: [{ identifier: true }], count: 1 }),
    },
    tracking: "smonn_db",
    ddl: true,
    builtinText: true,
    publicPath: true,
    tables: new Map([
      [
        "public.audit",
        {
          columns: new Map(Object.entries(columns).map(([name, type]) => [name, { type }])),
          writable: true,
        },
      ],
    ]),
    dropped: new Set(),
    indexes: new Set(),
  };
}

it.each([
  ["as target set id = 'new'", { id: TEXT }],
  ["set id = 'new' where id = 'old'", { id: TEXT }],
  ["set id = 'new'", {}],
  ["set id = 'new'", { id: INTEGER }],
  ["set id = source", { id: TEXT, source: INTEGER }],
  ["set id = 'two words'", { id: TEXT }],
])("requires proof for UPDATE %s on the resolved Dev columns", async (action, columns) => {
  const survives = await survivesReplay(
    `update public.audit ${action};`,
    updateProofContext(columns),
  );

  expect(survives("public.users.email")).toBe(false);
});

it("proves a simple assignment between known text columns", async () => {
  const survives = await survivesReplay("update public.audit set id = source;", {
    ...updateProofContext({ id: TEXT, source: TEXT }),
    ddl: false,
  });

  expect(survives("public.users.email")).toBe(true);
});

it("leaves writes in the tracking schema to the marker proof", async () => {
  const survives = await survivesReplay("update public.audit set id = 'new';", {
    ...updateProofContext({ id: TEXT }),
    tracking: "public",
  });

  expect(survives("public.users.email")).toBe(false);
});

it.each([
  "explain update public.audit set id = 'new';",
  "insert into public.audit values ('new');",
])("cannot prove the effects of %s", async (sql) => {
  const survives = await survivesReplay(sql, updateProofContext({ id: TEXT }));

  expect(survives("public.users.email")).toBe(false);
});
