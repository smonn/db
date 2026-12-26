import { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { first, second, tracking, useEjectProject } from "./eject-project.test-helper.ts";
import { main } from "./main.ts";

const { driver, url } = useTestDatabase();
const { cli, destination, args, recordApplied, writeConfig } = useEjectProject(driver, url);
const firstOutput = "-- migrate:up\nselect 1;\n\n-- migrate:down\n";
const secondOutput = "-- migrate:up\nselect 2;\n\n-- migrate:down\n";

it.each([
  { files: [firstOutput], description: "some files" },
  { files: [firstOutput, secondOutput], description: "all files" },
])("resumes a backfill after publishing $description", async ({ files }) => {
  await recordApplied(1);
  await driver.execute("create table public.schema_migrations (version varchar primary key)");
  await mkdir(destination());
  const path = join(destination(), first.filename);
  const names = [first.filename, second.filename];
  await Promise.all(
    files.map((content, index) => writeFile(join(destination(), names[index]!), content)),
  );
  const before = await stat(path, { bigint: true });

  expect(await main(args())).toBe(0);
  expect((await stat(path, { bigint: true })).ctimeNs).toBe(before.ctimeNs);
  expect(await readFile(join(destination(), second.filename), "utf8")).toBe(secondOutput);
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([
    { version: "000001" },
  ]);

  await driver.execute(`
    create or replace function refuse_eject_rewrite() returns trigger language plpgsql as $$
    begin
      raise exception 'completed handoff tried to write';
    end;
    $$;
    create trigger refuse_eject_rewrite before insert on public.schema_migrations
      for each statement execute function refuse_eject_rewrite();
  `);
  const secondBefore = await stat(join(destination(), second.filename), { bigint: true });
  expect(await main(args())).toBe(0);
  expect((await stat(path, { bigint: true })).ctimeNs).toBe(before.ctimeNs);
  expect((await stat(join(destination(), second.filename), { bigint: true })).ctimeNs).toBe(
    secondBefore.ctimeNs,
  );
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([
    { version: "000001" },
  ]);
});

it.each([
  { name: first.filename, message: "conflicts with the plan" },
  { name: "000003-extra.sql", message: "unexpected destination migration" },
])("refuses to publish when $name conflicts", async ({ name, message }) => {
  await recordApplied(1);
  await mkdir(destination());
  const path = join(destination(), name);
  await writeFile(path, "keep me");

  expect(await main(args())).toBe(1);
  expect(cli.stdout).toContain(message);
  expect(await readdir(destination())).toEqual([name]);
  expect(await readFile(path, "utf8")).toBe("keep me");
  expect(
    (await driver.query("select to_regclass('public.schema_migrations') as present")).rows,
  ).toEqual([{ present: null }]);
});

it("refuses to publish when the destination has an unexpected version", async () => {
  await recordApplied(1);
  await driver.execute(`
    create table public.schema_migrations (version varchar primary key);
    insert into public.schema_migrations values ('000003');
  `);

  expect(await main(args())).toBe(1);
  expect(cli.stdout).toContain("unexpected version 000003");
  await expect(readdir(destination())).rejects.toMatchObject({ code: "ENOENT" });
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([
    { version: "000003" },
  ]);
});

it("leaves dbmate bookkeeping absent when file publication fails", async () => {
  await recordApplied(1);
  await mkdir(destination(), { mode: 0o500 });

  try {
    expect(await main(args())).toBe(1);
    expect(cli.stdout).toContain("EACCES");
    expect(await readdir(destination())).toEqual([]);
    const { rows } = await driver.query(
      "select to_regclass('public.schema_migrations') as present",
    );
    expect(rows).toEqual([{ present: null }]);
  } finally {
    await chmod(destination(), 0o700);
  }
});

it("refuses to backfill while another writer holds the destination table", async () => {
  await recordApplied(1);
  await driver.execute("create table public.schema_migrations (version varchar primary key)");

  await driver.transaction(async (tx) => {
    await tx.execute("insert into public.schema_migrations values ('000003')");
    expect(await main(args())).toBe(1);
    expect(cli.stdout).toContain("could not obtain lock");
  });
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([
    { version: "000003" },
  ]);
});

it("publishes files before backfill and rolls back every version when the backfill fails", async () => {
  await recordApplied(2);
  await driver.execute(`
    create table public.schema_migrations (
      version varchar primary key,
      constraint reject_second check (version <> '000002')
    );
  `);

  expect(await main(args())).toBe(1);
  expect(cli.stdout).toContain("reject_second");
  expect(await readFile(join(destination(), first.filename), "utf8")).toBe(firstOutput);
  expect(await readFile(join(destination(), second.filename), "utf8")).toBe(secondOutput);
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([]);
});

it("creates dbmate's table in an absent URL schema with no applied versions", async () => {
  const dbUrl = new URL(url);
  dbUrl.searchParams.set("search_path", "pending_handoff,public");
  await writeConfig(dbUrl.href);
  await tracking.ensureMigrationsTable(driver);

  expect(await main(args())).toBe(0);
  expect(JSON.parse(cli.stdout)).toMatchObject({
    plan: { bookkeeping: { createSchema: '"pending_handoff"', insertVersions: [] } },
  });
  expect(
    (await driver.query("select version from pending_handoff.schema_migrations")).rows,
  ).toEqual([]);
  expect(await readFile(join(destination(), first.filename), "utf8")).toBe(firstOutput);
});

it("leaves the destination untouched when it cannot store version strings", async () => {
  await recordApplied(1);
  await driver.execute("create table public.schema_migrations (version integer primary key)");

  expect(await main(args())).toBe(1);
  expect(cli.stdout).toContain("cannot preserve version strings");
  await expect(readdir(destination())).rejects.toMatchObject({ code: "ENOENT" });
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([]);
});

it("rolls back a backfill that rewrites an applied version", async () => {
  await recordApplied(1);
  await driver.execute(`
    create table public.schema_migrations (version varchar primary key);
    create function strip_version_padding() returns trigger language plpgsql as $$
    begin
      new.version := '1';
      return new;
    end;
    $$;
    create trigger strip_version_padding before insert on public.schema_migrations
      for each row execute function strip_version_padding();
  `);

  expect(await main(args())).toBe(1);
  expect(cli.stdout).toContain("unexpected version 1");
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([]);
});

it("rolls back a deferred version rewrite and reuses the published files on retry", async () => {
  await recordApplied(1);
  await driver.execute(`
    create table public.schema_migrations (version varchar primary key);
    create function rewrite_version() returns trigger language plpgsql as $$
    begin
      update public.schema_migrations set version = '1' where version = new.version;
      return null;
    end;
    $$;
    create constraint trigger rewrite_version after insert on public.schema_migrations
      deferrable initially deferred for each row execute function rewrite_version();
  `);
  const paths = [first, second].map(({ filename }) => join(destination(), filename));
  const readFiles = () => Promise.all(paths.map((path) => readFile(path)));

  const exit = await main(args());
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([]);
  expect(exit).toBe(1);
  expect(cli.stdout).toContain("unexpected version 1");
  const published = await readFiles();
  expect(published).toEqual([Buffer.from(firstOutput), Buffer.from(secondOutput)]);

  await driver.execute("drop trigger rewrite_version on public.schema_migrations");
  expect(await main(args())).toBe(0);
  expect(await readFiles()).toEqual(published);
  expect((await driver.query("select version from public.schema_migrations")).rows).toEqual([
    { version: "000001" },
  ]);
});

it.each([
  {
    history: "one applied version",
    prepare: () => recordApplied(1),
    message: "did not accept the planned versions",
  },
  {
    history: "no applied versions",
    prepare: () => tracking.ensureMigrationsTable(driver),
    message: "unexpected version 000001",
  },
])(
  "rolls back a dbmate table seeded during creation with $history",
  async ({ prepare, message }) => {
    await prepare();
    await driver.execute(`
      create function seed_new_tracking() returns event_trigger language plpgsql as $$
      begin
        insert into public.schema_migrations values ('000001');
      end;
      $$;
      create event trigger seed_new_tracking on ddl_command_end when tag in ('CREATE TABLE')
        execute function seed_new_tracking();
    `);
    try {
      expect(await main(args())).toBe(1);
      expect(cli.stdout).toContain(message);
      const { rows } = await driver.query(
        "select to_regclass('public.schema_migrations') as present",
      );
      expect(rows).toEqual([{ present: null }]);
    } finally {
      await driver.execute(
        "drop event trigger seed_new_tracking; drop function seed_new_tracking()",
      );
    }
  },
);
