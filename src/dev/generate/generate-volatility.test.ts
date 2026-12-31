import { expect, it } from "vitest";
import {
  defineDatabase,
  defineDomain,
  defineEnum,
  defineTable,
} from "../../runtime/definition/index.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { generate } from "./generate.ts";
import { generateOptions } from "./generate-options.test-helper.ts";
import { filesIn, memoryFileSystem } from "./memory-file-system.test-helper.ts";
import { useGenerateFrom } from "./test-database.test-helper.ts";

const { db, generateFrom } = useGenerateFrom();
const mood = defineEnum(["happy"]);
const expression = "('happy'::public.mood)::text";
const label = defineDomain((c) => c.text(), { default: expression });
const cast = `
  create type mood as enum ('happy');
  create function mood_text(mood) returns text language plpgsql stable as
    $$begin return 'happy'; end$$;
  create cast (mood as text) with function mood_text(mood);
`;

it("leaves column and domain defaults alone when only the cast's volatility changed", async () => {
  const t = defineTable((c) => ({ a: c.text().default(expression) }));
  const result = await generateFrom(
    defineDatabase({ public: { mood, label, t } }),
    `${cast}
     create domain label as text default ${expression};
     create table t (a text default ${expression});
     alter function mood_text(mood) volatile;`,
  );

  expect(result.file).toBe("absent");
  expect(result.hazards).toStrictEqual([]);
});

it("flags new columns that use the Shadow's volatile cast directly or through a domain", async () => {
  const t = defineTable((c) => ({
    id: c.integer(),
    a: c.text().default(expression),
    b: c.domain(label),
    other: c.domain(label).default("'fixed'"),
  }));
  const result = await generateFrom(
    defineDatabase({ public: { mood, label, t } }),
    `${cast}
     alter function mood_text(mood) volatile;
     create domain label as text default ${expression};
     create table t (id integer);`,
  );

  const direct = `alter table "public"."t" add column "a" text default (${expression});`;
  const inherited = 'alter table "public"."t" add column "b" public.label;';
  expect(result.hazards).toStrictEqual([
    { kind: "rewrite", statement: direct },
    { kind: "access_exclusive_lock", statement: direct },
    { kind: "rewrite", statement: inherited },
    { kind: "access_exclusive_lock", statement: inherited },
  ]);
  expect(result.sql).toContain(`-- hazard: rewrite\n-- hazard: access_exclusive_lock\n${direct}`);
  expect(result.sql).toContain(
    `-- hazard: rewrite\n-- hazard: access_exclusive_lock\n${inherited}`,
  );
});

it("still reports a different column default and domain nullability beside a volatility change", async () => {
  const t = defineTable((c) => ({ a: c.text().default("'fixed'") }));
  const definition = defineDatabase({ public: { mood, label, t } });
  const migration = await writeMigration(
    "000001-start.sql",
    undefined,
    `${cast}
     alter function mood_text(mood) volatile;
     create domain label as text default ${expression} not null;
     create table t (a text default ${expression});`,
  );
  const files = memoryFileSystem({
    ...filesIn("db/migrations", [migration]),
    "db/migrations/current.sql": "select 1;\n",
  });

  const result = await generate(generateOptions(db, files, definition));

  expect(result.leftover).toContain('default "public"."t"."a"."default" is');
  expect(result.leftover).toContain('domain "public"."label" is');
});
