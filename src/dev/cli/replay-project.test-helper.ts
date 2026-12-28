import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, expect } from "vitest";
import type { TestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { useCliProject, type CliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

type Generate = (
  files: readonly string[],
  current?: string,
) => Promise<{ code: number; document: unknown }>;
type ReplayProject = {
  readonly setup: (drift: string, owned?: string) => Promise<Generate>;
  readonly state: () => Promise<unknown[]>;
  readonly define: (tables: string) => Promise<void>;
};

export function useReplayProject(db: TestDatabase): ReplayProject {
  const project = useCliProject();
  const definition = pathToFileURL(
    join(import.meta.dirname, "../../runtime/definition/index.ts"),
  ).href;

  async function define(tables: string) {
    await writeFile(
      join(project.dir, "definition.ts"),
      `import {defineDatabase, defineTable} from "${definition}";
export default defineDatabase({ public: { ${tables} } });`,
    );
  }

  beforeEach(async () => {
    await db.driver.execute(
      "drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;",
    );
    await mkdir(join(project.dir, "migrations"));
    await define("users: defineTable(c => ({ id: c.text(), email: c.text() }))");
    await writeFile(
      join(project.dir, "smonndb.config.ts"),
      `export default {definition:"./definition.ts",migrations:"./migrations",url:${JSON.stringify(db.url)}};`,
    );
  });

  async function state() {
    return (
      await db.driver.query(`select
    (select jsonb_agg(u) from public.users u) as data,
    (select jsonb_agg(a order by attnum) from pg_attribute a where attrelid='public.users'::regclass) as attributes,
    (select jsonb_agg(k order by oid) from pg_constraint k where conrelid='public.users'::regclass) as constraints,
    (select jsonb_agg(d order by objsubid) from pg_description d where objoid='public.users'::regclass) as comments,
    (select jsonb_agg(m order by sequence) from smonn_db.migrations m) as recorded,
    (select jsonb_agg(c) from smonn_db.current c) as current`)
    ).rows;
  }
  return { setup: (drift, owned) => setup(db, project, drift, owned), state, define };
}

async function setup(
  db: TestDatabase,
  project: CliProject,
  drift: string,
  owned = "",
): Promise<Generate> {
  const config = join(project.dir, "smonndb.config.ts");
  const migrations = join(project.dir, "migrations");
  const first = await writeMigration(
    "000001-users.sql",
    undefined,
    `create table public.users(id text, email text);${owned}\n`,
  );
  await writeFile(join(migrations, first.filename), first.content);
  expect(await main(["reset", "--config", config])).toBe(0);
  await db.driver.execute(`insert into public.users values ('1','secret');${drift}`);
  return async (files: readonly string[], current?: string) => {
    await files.reduce(async (previous, sql, i) => {
      const next = await writeMigration(`00000${i + 2}-change.sql`, await previous, `${sql}\n`);
      await writeFile(join(migrations, next.filename), next.content);
      return next.hash;
    }, Promise.resolve(first.hash));
    if (current !== undefined) await writeFile(join(migrations, "current.sql"), `${current}\n`);
    const offset = project.stdout.length;
    const code = await main(["generate", "--json", "--config", config]);
    const document: unknown = JSON.parse(project.stdout.slice(offset));
    return { code, document };
  };
}

export const protect = `
  comment on column public.users.email is 'private';
  grant select(email) on public.users to public;
  alter table public.users add constraint nonempty check (email <> '');`;

export function expectRefusal(
  result: { code: number; document: unknown },
  ...details: string[]
): void {
  expect(result).toMatchObject({
    code: 1,
    document: { ok: false, error: { code: "unmodeled_blocker" } },
  });
  for (const detail of ["public.users.email", ...details]) {
    expect(result.document).toHaveProperty("error.message", expect.stringContaining(detail));
  }
}
