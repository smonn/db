import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { trackingSchema, writeMigration } from "../../runtime/internal/index.ts";
import { dbmateImport, importDbmate } from "../codemod/index.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const cli = useCliProject();
const { driver, url } = useTestDatabase();
const source = () => join(cli.dir, "dbmate");
const destination = () => join(cli.dir, "committed");
const config = () => join(cli.dir, "smonndb.config.ts");
const args = () => ["import", "dbmate", "--dbmate-dir", source(), "--config", config()];
const tracking = trackingSchema("imported");
const migration = "-- migrate:up\nselect 1;\n-- migrate:down\n";
const write = (name: string) => writeFile(join(source(), name), migration);

beforeEach(async () => {
  await driver.execute(
    "drop schema if exists imported cascade; drop table if exists schema_migrations",
  );
  await mkdir(source());
  await writeFile(
    config(),
    `export default { definition: "./unused.ts", migrations: "./committed", trackingSchema: "imported", url: ${JSON.stringify(url)} };`,
  );
});

async function ledger(...versions: string[]) {
  await driver.execute("create table schema_migrations (version varchar primary key)");
  await driver.query("insert into schema_migrations (version) select unnest($1::varchar[])", [
    versions,
  ]);
}

it("refuses a renumbered filename over 255 UTF-8 bytes before publishing", async () => {
  const slug = "ø".repeat(122) + "a";
  const from = `2-${slug}.sql`;
  const to = `000002-${slug}.sql`;
  await ledger("1", "2");
  await write("1-first.sql");
  await write(from);

  const previewStatus = await main([...args(), "--dry-run"]);
  const previewError = cli.stderr;
  const applyStatus = await main(args());
  expect(await readdir(cli.dir)).toEqual(["dbmate", "smonndb.config.ts"]);
  expect(await tracking.hasMigrationsTable(driver)).toBe(false);
  expect([previewStatus, applyStatus]).toEqual([1, 1]);
  expect(previewError).toContain(from);
  expect(previewError).toContain(`destination filename ${to} exceeds 255 bytes in UTF-8`);
  expect(cli.stderr.slice(previewError.length)).toBe(previewError);
});

it("publishes a renumbered filename of exactly 255 UTF-8 bytes", async () => {
  const slug = "ø".repeat(122);
  await ledger();
  await write(`1-${slug}.sql`);
  expect(await main(args())).toBe(0);
  expect(await readdir(destination())).toEqual([`000001-${slug}.sql`]);
});

it("keeps an identical 256-byte filename on retry and backfills its row", async () => {
  await ledger("1");
  const slug = "ø".repeat(122) + "a";
  const from = `1-${slug}.sql`;
  const to = `000001-${slug}.sql`;
  const existing = await writeMigration(to, undefined, "select 1;");
  const options = {
    driver,
    trackingSchema: "imported",
    dbmateUrlSchema: "",
    containsDirectory: () => false,
    source: {
      directory: source(),
      list: () => Promise.resolve([{ filename: from, content: migration }]),
    },
    destination: {
      directory: destination(),
      hasCurrent: () => Promise.resolve(false),
      list: () => Promise.resolve([{ name: to, kind: "file" as const }]),
      matches: ({ content }: { content: string }) => Promise.resolve(content === existing.content),
    },
  };
  const preview = await importDbmate(dbmateImport, { ...options, publish: undefined });
  expect(preview.files).toMatchObject([{ from, to, action: "keep" }]);
  const publish = {
    mkdir: () => Promise.resolve(),
    file: () => Promise.reject(new Error("unexpected publication")),
  };
  expect(await importDbmate(dbmateImport, { ...options, publish })).toEqual(preview);
  expect(await tracking.readRecorded(driver)).toMatchObject([{ filename: to }]);
});

it.each([
  ["the column", "alter table imported.migrations add column tenant text not null"],
  [
    "a domain",
    `create domain imported.required as text not null;
     alter table imported.migrations add column tenant imported.required`,
  ],
  [
    "a base domain",
    `create domain imported.required as text not null;
     create domain imported.nested as imported.required;
     alter table imported.migrations add column tenant imported.nested`,
  ],
  [
    "the column even when a trigger supplies it",
    `alter table imported.migrations add column tenant text not null;
     create function imported.fill_tenant() returns trigger language plpgsql as $$
       begin new.tenant := 'main'; return new; end $$;
     create trigger fill_tenant before insert on imported.migrations
       for each row execute function imported.fill_tenant()`,
  ],
])("refuses an unsupplied value required by %s before publishing", async (_, ddl) => {
  await ledger("9");
  await write("9-test.sql");
  await tracking.ensureMigrationsTable(driver);
  await driver.execute(ddl);

  const previewStatus = await main([...args(), "--dry-run"]);
  const previewError = cli.stderr;
  const applyStatus = await main(args());
  expect(await readdir(cli.dir)).toEqual(["dbmate", "smonndb.config.ts"]);
  expect(await tracking.readRecorded(driver)).toEqual([]);
  expect([previewStatus, applyStatus]).toEqual([1, 1]);
  expect(previewError).toContain(
    'destination table "imported"."migrations" requires a value for "tenant"',
  );
  expect(cli.stderr.slice(previewError.length)).toBe(previewError);
});

it("backfills an existing tracking table with nullable and automatically filled columns", async () => {
  await ledger("9");
  await write("9-test.sql");
  await tracking.ensureMigrationsTable(driver);
  await driver.execute(`create domain imported.region as text not null default 'east';
    alter table imported.migrations
    add column note text,
    add column tenant text not null default 'main',
    add column region imported.region not null,
    add column label text generated always as (upper(tenant)) stored not null,
    add column id integer generated always as identity`);

  expect(await main([...args(), "--dry-run"])).toBe(0);
  expect(await main(args())).toBe(0);
  const { rows } = await driver.query(
    "select id, note, tenant, region, label from imported.migrations",
  );
  expect(rows).toEqual([{ id: 1, note: null, tenant: "main", region: "east", label: "MAIN" }]);
});

it("accepts an extra required tracking column when there are no rows to backfill", async () => {
  await ledger();
  await write("9-test.sql");
  await tracking.ensureMigrationsTable(driver);
  await driver.execute("alter table imported.migrations add column tenant text not null");

  expect(await main([...args(), "--dry-run"])).toBe(0);
  expect(await main(args())).toBe(0);
  expect(await readdir(destination())).toEqual(["000001-test.sql"]);
  expect(await tracking.readRecorded(driver)).toEqual([]);
});
