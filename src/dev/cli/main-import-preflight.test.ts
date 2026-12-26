import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { trackingSchema } from "../../runtime/internal/index.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const cli = useCliProject();
const { driver, url } = useTestDatabase();
const source = () => join(cli.dir, "dbmate");
const destination = () => join(cli.dir, "committed");
const config = () => join(cli.dir, "smonndb.config.ts");
const args = () => ["import", "dbmate", "--dbmate-dir", source(), "--config", config()];
const tracking = trackingSchema("imported");
const write = (name: string) =>
  writeFile(join(source(), name), "-- migrate:up\nselect 1;\n-- migrate:down\n");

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

it("refuses to backfill an empty tracking table with an unsupplied required column", async () => {
  await ledger("9");
  await write("9-test.sql");
  await tracking.ensureMigrationsTable(driver);
  await driver.execute("alter table imported.migrations add column tenant text not null");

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
  await driver.execute(`alter table imported.migrations
    add column note text,
    add column tenant text not null default 'main',
    add column id integer generated always as identity`);

  expect(await main([...args(), "--dry-run"])).toBe(0);
  expect(await main(args())).toBe(0);
  expect((await driver.query("select id, note, tenant from imported.migrations")).rows).toEqual([
    { id: 1, note: null, tenant: "main" },
  ]);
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
