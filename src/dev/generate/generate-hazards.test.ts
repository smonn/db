import { expect, it } from "vitest";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { generate } from "./generate.ts";
import { generateOptions } from "./generate-options.test-helper.ts";
import { useGenerateDatabase } from "./test-database.test-helper.ts";
import { filesIn, memoryFileSystem } from "./memory-file-system.test-helper.ts";

const db = useGenerateDatabase();

it("writes each Hazard as a comment above its statement and returns it", async () => {
  const fileSystem = memoryFileSystem(
    filesIn("db/migrations", [
      await writeMigration(
        "000001-create.sql",
        undefined,
        "create table public.users (id integer not null, nickname text);\ncreate table public.old (id integer);\n",
      ),
    ]),
  );
  const definition = defineDatabase({
    public: { users: defineTable((c) => ({ id: c.bigint().notNull() })) },
  });

  const result = await generate(generateOptions(db, fileSystem, definition));

  const dropColumn = `alter table "public"."users" drop column "nickname";`;
  const dropTable = `drop table "public"."old";`;
  const retype = `alter table "public"."users" alter column "id" type bigint;`;
  expect(result.sql).toBe(
    `-- hazard: data_loss\n${dropColumn}\n\n-- hazard: data_loss\n${dropTable}\n\n` +
      `-- hazard: rewrite\n-- hazard: access_exclusive_lock\n${retype}\n`,
  );
  expect(result.hazards).toStrictEqual([
    { kind: "data_loss", statement: dropColumn },
    { kind: "data_loss", statement: dropTable },
    { kind: "rewrite", statement: retype },
    { kind: "access_exclusive_lock", statement: retype },
  ]);
  expect(fileSystem.files.get("db/migrations/current.sql")).toContain(
    `-- hazard: data_loss\n${dropColumn}`,
  );
});

it("flags the loss of the original JSON text when retyping to jsonb", async () => {
  const fileSystem = memoryFileSystem(
    filesIn("db/migrations", [
      await writeMigration(
        "000001-create.sql",
        undefined,
        `create table public.documents (value json);
insert into public.documents values ('{ "key": 1, "key": 2 }');
`,
      ),
    ]),
  );
  const definition = defineDatabase({
    public: { documents: defineTable((c) => ({ value: c.jsonb() })) },
  });

  const result = await generate(generateOptions(db, fileSystem, definition));

  const retype = 'alter table "public"."documents" alter column "value" type jsonb;';
  expect(result.sql).toBe(
    `-- hazard: data_loss\n-- hazard: rewrite\n-- hazard: access_exclusive_lock\n${retype}\n`,
  );
  expect(result.hazards.map(({ kind }) => kind)).toStrictEqual([
    "data_loss",
    "rewrite",
    "access_exclusive_lock",
  ]);
  expect((await db.driver.query("select value::text from public.documents")).rows).toStrictEqual([
    { value: '{"key": 2}' },
  ]);
});

it("creates, drops, and retypes json columns", async () => {
  const fileSystem = memoryFileSystem(
    filesIn("db/migrations", [
      await writeMigration(
        "000001-create.sql",
        undefined,
        `create table public.documents (value jsonb, removed json);
insert into public.documents values ('{"key": 1}', 'true');
`,
      ),
    ]),
  );
  const definition = defineDatabase({
    public: {
      documents: defineTable((c) => ({ value: c.json<{ key: number }>(), added: c.json() })),
    },
  });

  const result = await generate(generateOptions(db, fileSystem, definition));

  const drop = 'alter table "public"."documents" drop column "removed";';
  const retype = 'alter table "public"."documents" alter column "value" type json;';
  expect(result.sql).toContain('alter table "public"."documents" add column "added" json;');
  expect(result.hazards).toStrictEqual([
    { kind: "data_loss", statement: drop },
    { kind: "rewrite", statement: retype },
    { kind: "access_exclusive_lock", statement: retype },
  ]);
  expect(
    (
      await db.driver.query(
        "select value::text, pg_typeof(added)::text as added from public.documents",
      )
    ).rows,
  ).toStrictEqual([{ value: '{"key": 1}', added: "json" }]);
});
