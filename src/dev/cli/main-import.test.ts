import { mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { trackingSchema, parseMigration, writeMigration } from "../../runtime/internal/index.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const cli = useCliProject();
const { driver, url } = useTestDatabase();
const source = () => join(cli.dir, "dbmate");
const destination = () => join(cli.dir, "committed");
const config = () => join(cli.dir, "smonndb.config.ts");
const args = (dir = source()) => ["import", "dbmate", "--dbmate-dir", dir, "--config", config()];
const migration = "-- migrate:up\nselect 1;\n-- migrate:down\n";
const write = (name: string, body = migration) => writeFile(join(source(), name), body);
const tracking = trackingSchema("imported");
const writeConfig = (databaseUrl = url, path = config()) =>
  writeFile(
    path,
    `export default { definition: "./unused.ts", migrations: "./committed", trackingSchema: "imported", url: ${JSON.stringify(databaseUrl)} };`,
  );

async function ledger(...versions: string[]) {
  await driver.execute("create table schema_migrations (version varchar primary key)");
  await driver.query("insert into schema_migrations (version) select unnest($1::varchar[])", [
    versions,
  ]);
}

async function refusal(dir = source()) {
  expect(await main([...args(dir), "--dry-run"])).toBe(1);
  return cli.stderr;
}

beforeEach(async () => {
  await driver.execute(
    "drop schema if exists imported cascade; drop table if exists schema_migrations",
  );
  await mkdir(source());
  await writeConfig();
});

it("previews a split applied version in filename order, without writing", async () => {
  await ledger("10");
  await write("2.sql");
  await symlink("missing", join(source(), "readme.sql"));
  await mkdir(join(source(), "1-directory.sql"));
  await write(
    "10_add.sql",
    [
      "\uFEFF -- header",
      "-- migrate:up transaction:true",
      "select 1;",
      "-- migrate:down",
      "select 2;",
      "-- migrate:up transaction:false",
      "select 3;",
      "-- migrate:down",
      "select 4;",
      "",
    ].join("\r\n"),
  );
  expect(await main([...args(), "--dry-run", "--json"])).toBe(0);
  expect(JSON.parse(cli.stdout)).toMatchObject({
    command: "import",
    ok: true,
    plan: {
      source: { tool: "dbmate" },
      files: [
        {
          from: "10_add.sql",
          to: "000001-add.sql",
          status: "applied",
          action: "write",
          version: "10",
          content: expect.stringMatching(
            /^--! Previous: -\n--! Hash: sha256:[a-f0-9]{64}\n\nselect 1;\n$/u,
          ) as unknown,
        },
        {
          from: "10_add.sql",
          to: "000002-add.sql",
          status: "applied",
          action: "write",
          version: "10",
          content: expect.stringMatching(
            /^--! Previous: sha256:[a-f0-9]{64}\n--! Hash: sha256:[a-f0-9]{64}\n--! no-transaction\n\nselect 3;\n$/u,
          ) as unknown,
        },
        { from: "2.sql", to: "000003-migration.sql", status: "pending" },
      ],
      bookkeeping: {
        createSchema: '"imported"',
        createTable: true,
        insertMigrations: ["000001-add.sql", "000002-add.sql"],
      },
      losses: [
        "Migration files are renumbered.",
        "Original applied timestamps are unavailable.",
        "10_add.sql: CRLF normalized to LF.",
        "10_add.sql: comments above the first marker are discarded.",
        "10_add.sql: down section 1 is discarded.",
        "10_add.sql: down section 2 is discarded.",
      ],
    },
  });
  expect(await readdir(cli.dir)).toEqual(["dbmate", "smonndb.config.ts"]);
  expect((await driver.query("select to_regnamespace('imported') is null as absent")).rows).toEqual(
    [{ absent: true }],
  );
});

it("prints a text plan with every file pending for an empty source table", async () => {
  await ledger();
  await write("000009_tail.sql");
  await write("12part-one.sql");
  await mkdir(destination());
  await writeFile(join(destination(), "README.md"), "notes");
  expect(await main([...args(), "--dry-run"])).toBe(0);
  expect(cli.stdout).toContain('"public"."schema_migrations"');
  expect(cli.stdout).toContain('create "imported"."migrations"');
  expect(cli.stdout).toContain(
    "write 000009_tail.sql -> 000001-tail.sql (pending, version 000009)",
  );
  expect(cli.stdout).toContain("loss: Migration files are renumbered.");
  expect(cli.stdout).not.toContain("insert migrations");
  expect(cli.stdout).toContain("write 12part-one.sql -> 000002-part-one.sql");
  expect(await main(args())).toBe(0);
  expect(await tracking.readRecorded(driver)).toEqual([]);
});

it("refuses a ledger that cannot store version strings", async () => {
  await driver.execute("create table schema_migrations (version int)");
  expect(await refusal()).toContain(
    'source table "public"."schema_migrations" cannot preserve version strings',
  );
});

it("reads the dbmate ledger in a repeatable read, read-only transaction", async () => {
  await driver.execute(`create schema imported;
    create view imported.schema_migrations as
      select case when current_setting('transaction_read_only') = 'on'
        and current_setting('transaction_isolation') = 'repeatable read'
      then '9' else 'unexpected' end::varchar as version`);
  const dbUrl = new URL(url);
  dbUrl.searchParams.set("options", "-csearch_path=imported");
  await writeConfig(dbUrl.href);
  await write("9-test.sql");
  expect(await main([...args(), "--dry-run"])).toBe(0);
  expect(cli.stdout).toContain('insert migrations 000001-test.sql into "imported"."migrations"');
});

it("refuses a duplicate version", async () => {
  await write("10_a.sql");
  await write("10_b.sql");
  expect(await refusal()).toContain("10_b.sql: duplicate dbmate version 10");
});

it("requires the source table to exist", async () => {
  expect(await refusal()).toContain('source table "public"."schema_migrations" does not exist');
});

it("refuses a recorded version with no source file", async () => {
  await ledger("99");
  expect(await refusal()).toContain("version 99 has no unique source file");
});

it("refuses an applied version after a pending file", async () => {
  await ledger("2");
  await write("10.sql");
  await write("2.sql");
  expect(await refusal()).toContain("2.sql: applied dbmate versions must form a prefix");
});

it("refuses directories that overlap", async () => {
  expect(await refusal(cli.dir)).toContain("migration directories overlap");
});

it("refuses a Current migration on disk", async () => {
  await mkdir(destination());
  await writeFile(join(destination(), "current.sql"), "");
  expect(await refusal()).toContain("current.sql is a Current migration");
});

it("refuses a recorded Current migration", async () => {
  await ledger();
  await tracking.createCurrentTable(driver);
  await tracking.recordCurrent(driver, "current");
  expect(await refusal()).toContain('"imported"."current" records a Current migration');
});

it.each([
  ["000001-test.sql", "destination file 000001-test.sql conflicts with the plan"],
  ["unexpected.sql", "unexpected destination migration unexpected.sql"],
])("refuses the destination file %s", async (name, error) => {
  await write("9-test.sql");
  await mkdir(destination());
  const path = join(destination(), name);
  await writeFile(path, "different");
  expect(await main(args())).toBe(1);
  expect(cli.stderr).toContain(error);
  expect(await readdir(destination())).toEqual([name]);
  expect(await readFile(path, "utf8")).toBe("different");
  expect(await tracking.hasMigrationsTable(driver)).toBe(false);
});

it("refuses conflicting destination rows", async () => {
  await ledger("9");
  await write("9-test.sql");
  await tracking.ensureMigrationsTable(driver);
  const other = await writeMigration("000001-test.sql", undefined, "select 2;");
  await tracking.recordMigration(driver, parseMigration(other));
  expect(await main([...args(), "--dry-run", "--json"])).toBe(1);
  expect(JSON.parse(cli.stdout)).toMatchObject({
    command: "import",
    ok: false,
    error: {
      code: "chain_broken",
      message: expect.stringContaining("000001-test.sql: recorded as") as unknown,
    },
  });
});

async function recordDestination() {
  await ledger("9");
  await write("9-test.sql");
  const file = await writeMigration("000001-test.sql", undefined, "select 1;");
  await tracking.ensureMigrationsTable(driver);
  await tracking.recordMigration(driver, parseMigration(file));
  return file;
}

it("refuses missing files when destination rows are present", async () => {
  await recordDestination();
  expect(await refusal()).toContain("destination files or applied membership differ from the plan");
});

it("keeps matching destination files and rows", async () => {
  const file = await recordDestination();
  await mkdir(destination());
  await writeFile(join(destination(), file.filename), file.content);
  expect(await main([...args(), "--dry-run", "--json"])).toBe(0);
  expect(JSON.parse(cli.stdout)).toMatchObject({
    plan: {
      files: [{ action: "keep", status: "applied" }],
      bookkeeping: { createSchema: null, createTable: false, insertMigrations: [] },
    },
  });
});

it("keeps published files across rollback, retry, and completed import", async () => {
  await ledger("10", "20");
  await Promise.all([write("10-first.sql"), write("20-second.sql")]);
  await mkdir(destination());
  const first = await writeMigration("000001-first.sql", undefined, "select 1;");
  const path = join(destination(), first.filename);
  await writeFile(path, first.content);
  const stamp = async () => (await stat(path, { bigint: true })).ctimeNs;
  const before = await stamp();
  await tracking.ensureMigrationsTable(driver);
  await driver.execute(`create function imported.reject_second() returns trigger language plpgsql as $$
    begin
      delete from imported.migrations where sequence = 2;
      return null;
    end;
    $$;
    create constraint trigger reject_second after insert on imported.migrations
    deferrable initially deferred for each row execute function imported.reject_second();`);

  expect(await main(args())).toBe(1);
  expect(cli.stderr).toContain("did not accept the planned migrations");
  expect(await tracking.readRecorded(driver)).toEqual([]);
  expect(await readdir(destination())).toEqual(["000001-first.sql", "000002-second.sql"]);

  await driver.execute("drop trigger reject_second on imported.migrations");
  expect(await main(args())).toBe(0);
  expect(await tracking.readRecorded(driver)).toHaveLength(2);
  const readOnly = new URL(url);
  readOnly.searchParams.set("options", "-cdefault_transaction_read_only=on");
  const repeatConfig = join(cli.dir, "repeat.config.ts");
  await writeConfig(readOnly.href, repeatConfig);
  expect(await main([...args().slice(0, -1), repeatConfig])).toBe(0);
  expect(await stamp()).toBe(before);
});

it.each([
  ["delete from schema_migrations", "applied membership differ from the plan"],
  [
    "update imported.migrations set filename = '000001-other.sql'",
    "000001-other.sql: recorded filename disagrees with the plan",
  ],
])("refuses inconsistent bookkeeping after %s", async (change, message) => {
  const file = await recordDestination();
  await mkdir(destination());
  await writeFile(join(destination(), file.filename), file.content);
  await driver.execute(change);
  expect(await refusal()).toContain(message);
});
