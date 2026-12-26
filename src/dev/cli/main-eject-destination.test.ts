import { mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { first, second, tracking, useEjectProject } from "./eject-project.test-helper.ts";
import { main } from "./main.ts";

const { driver, url } = useTestDatabase();
const { cli, source, destination, writeConfig, args, refusal, recordApplied } = useEjectProject(
  driver,
  url,
);
const firstOutput = "-- migrate:up\nselect 1;\n\n-- migrate:down\n";
const secondOutput = "-- migrate:up\nselect 2;\n\n-- migrate:down\n";

it.each([
  { name: "000003-extra.sql", content: "", message: "unexpected destination migration" },
  { name: first.filename, content: "different", message: "conflicts with the plan" },
])("refuses conflicting destination file $name", async ({ name, content, message }) => {
  await mkdir(destination());
  await writeFile(join(destination(), name), content);
  const error = await refusal();
  expect(error).toContain(name);
  expect(error).toContain(message);
});

it("refuses a directory in place of a planned destination file", async () => {
  await mkdir(join(destination(), first.filename), { recursive: true });
  expect(await refusal()).toContain(`destination file ${first.filename} conflicts with the plan`);
});

it.each([
  { versions: "('000003')", applied: 1, message: "has unexpected version 000003" },
  { versions: "('000001')", applied: 2, message: "is missing version 000002" },
  {
    versions: "('000001')",
    applied: 1,
    message: `already has rows but ${second.filename} is missing`,
  },
] as const)("refuses a destination table with $message", async ({ versions, applied, message }) => {
  await recordApplied(applied);
  await mkdir(destination());
  await writeFile(join(destination(), first.filename), firstOutput);
  await driver.execute(
    `create table public.schema_migrations (version varchar primary key); insert into public.schema_migrations values ${versions}`,
  );
  expect(await refusal()).toContain(`destination table "public"."schema_migrations" ${message}`);
});

it.each(["integer", "varchar(5)", "char(8)", "text generated always as ('1') stored"])(
  "refuses an empty destination whose %s version would lose membership",
  async (type) => {
    await recordApplied(1);
    await driver.execute(`create table public.schema_migrations (version ${type} primary key)`);
    expect(await refusal()).toContain(
      'destination table "public"."schema_migrations" cannot preserve version strings',
    );
  },
);

it.each(["text", "varchar", "varchar(6)"])(
  "keeps leading zeros for a %s destination version",
  async (type) => {
    await recordApplied(1);
    await driver.execute(`create table public.schema_migrations (version ${type} primary key)`);
    expect(await main([...args(), "--dry-run"])).toBe(0);
    expect(JSON.parse(cli.stdout)).toMatchObject({
      plan: { bookkeeping: { createTable: false, insertVersions: ["000001"] } },
    });
  },
);

it("checks the width of pending versions too", async () => {
  await tracking.ensureMigrationsTable(driver);
  await driver.execute("create table public.schema_migrations (version varchar(5) primary key)");
  expect(await refusal()).toContain("cannot preserve version strings");
});

it("refuses a destination path occupied by a regular file", async () => {
  await writeFile(destination(), "");
  expect(await refusal()).toContain("ENOTDIR");
});

it("refuses a destination below a path occupied by a regular file", async () => {
  await writeFile(destination(), "");
  expect(await refusal("failed", join(destination(), "nested"))).toContain("lstat");
});

it.each([
  { options: "-csearch_path=eject_tracking", schema: "eject_tracking" },
  { options: "-csearch_path=absent", schema: "public" },
])(
  "previews an empty source table with current_schema fallback to $schema",
  async ({ options, schema }) => {
    await tracking.ensureMigrationsTable(driver);
    const dbUrl = new URL(url);
    dbUrl.searchParams.set("options", options);
    await writeConfig(dbUrl.href);
    expect(await main([...args(), "--dry-run"])).toBe(0);
    expect(JSON.parse(cli.stdout)).toMatchObject({
      command: "eject",
      ok: true,
      plan: {
        destination: { table: `"${schema}"."schema_migrations"` },
        files: [{ status: "pending" }, { status: "pending" }],
        bookkeeping: { createSchema: null, createTable: true, insertVersions: [] },
      },
    });
    await expect(readdir(cli.dir)).resolves.not.toContain("dbmate");
  },
);

it.each([
  { complete: false, actions: ["keep", "write"], inserts: ["000001"] },
  { complete: true, actions: ["keep", "keep"], inserts: [] },
])("previews a retry with complete=$complete", async ({ complete, actions, inserts }) => {
  await seedRetry(complete);
  expect(await main([...args(), "--dry-run"])).toBe(0);
  expect(JSON.parse(cli.stdout)).toMatchObject({
    command: "eject",
    ok: true,
    plan: {
      files: [{ action: actions[0] }, { action: actions[1] }],
      bookkeeping: { createTable: false, insertVersions: inserts },
    },
  });
});

async function seedRetry(complete: boolean): Promise<void> {
  await recordApplied(1);
  await driver.execute("create table public.schema_migrations (version varchar primary key)");
  await mkdir(destination());
  await writeFile(join(destination(), first.filename), firstOutput);
  if (complete) {
    await writeFile(join(destination(), second.filename), secondOutput);
    await driver.execute("insert into public.schema_migrations values ('000001')");
  }
}

it("lists all planned backfill versions in text", async () => {
  await recordApplied(2);
  expect(await main([...args().slice(0, -1), "--dry-run"])).toBe(0);
  expect(cli.stdout).toContain('insert versions 000001, 000002 into "public"."schema_migrations"');
});

it("prints the mapping and losses for a completed handoff", async () => {
  await seedRetry(true);
  expect(await main([...args().slice(0, -1), "--dry-run"])).toBe(0);
  expect(cli.stdout.trimEnd().split("\n")).toEqual([
    `source ${await realpath(source())} ("eject_tracking"."migrations")`,
    `destination dbmate ${await realpath(destination())} ("public"."schema_migrations")`,
    "keep 000001-first.sql -> 000001-first.sql (applied, version 000001)",
    "keep 000002-second.sql -> 000002-second.sql (pending, version 000002)",
    "loss: Applied timestamps are not carried over.",
    "loss: dbmate does not enforce the source hash chain.",
  ]);
});
