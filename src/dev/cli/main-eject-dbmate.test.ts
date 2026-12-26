import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveBinary } from "dbmate";
import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const cli = useCliProject();
const { driver, url } = useTestDatabase();

it("hands an applied migration and two pending migrations to dbmate", async () => {
  const source = join(cli.dir, "source");
  const destination = join(cli.dir, "handoff", "dbmate");
  const config = join(cli.dir, "smonndb.config.ts");
  const first = await writeMigration(
    "000001-create.sql",
    undefined,
    "create table items (id int);",
  );
  const second = await writeMigration(
    "000002-insert.sql",
    first.hash,
    "insert into items values (7);",
  );
  const third = await writeMigration(
    "000003-index.sql",
    second.hash,
    "create index concurrently items_id on items (id);",
    { noTransaction: true },
  );
  await mkdir(source);
  await writeFile(
    config,
    'export default { definition: "./unused.ts", migrations: "./source", url: ' +
      JSON.stringify(url) +
      " };",
  );
  await writeFile(join(source, first.filename), first.content);
  expect(await main(["migrate", "--config", config])).toBe(0);
  await writeFile(join(source, second.filename), second.content);
  await writeFile(join(source, third.filename), third.content);
  const trackingBefore = await driver.query("select * from smonn_db.migrations");

  const eject = ["eject", "dbmate", "--dbmate-dir", destination, "--config", config, "--json"];
  const start = cli.stdout.length;
  expect(await main(eject)).toBe(0);
  expect(JSON.parse(cli.stdout.slice(start))).toMatchObject({
    command: "eject",
    ok: true,
    plan: {
      files: [
        { to: first.filename, status: "applied" },
        { to: second.filename, status: "pending" },
        { to: third.filename, status: "pending" },
      ],
    },
  });
  expect(await readFile(join(destination, third.filename), "utf8")).toContain(
    "-- migrate:up transaction:false\n",
  );
  expect((await driver.query("select id from items")).rows).toEqual([]);
  expect((await driver.query("select to_regclass('public.items_id') as pending")).rows).toEqual([
    { pending: null },
  ]);

  const dbUrl = new URL(url);
  dbUrl.searchParams.set("sslmode", "disable");
  const binary = resolveBinary();
  const dbmate = (command: "status" | "up") =>
    execFileSync(
      binary,
      ["--url", dbUrl.href, "--migrations-dir", destination, "--no-dump-schema", command],
      { cwd: cli.dir, encoding: "utf8" },
    );
  expect(dbmate("status")).toContain(
    ["[X] " + first.filename, "[ ] " + second.filename, "[ ] " + third.filename].join("\n"),
  );
  dbmate("up");
  expect((await driver.query("select id from items")).rows).toEqual([{ id: 7 }]);
  expect((await driver.query("select to_regclass('public.items_id') as applied")).rows).toEqual([
    { applied: "items_id" },
  ]);
  const versions = await driver.query(
    "select version from public.schema_migrations order by version",
  );
  expect(versions.rows).toEqual([
    { version: "000001" },
    { version: "000002" },
    { version: "000003" },
  ]);
  expect(await driver.query("select * from smonn_db.migrations")).toEqual(trackingBefore);
  expect(await readFile(join(source, first.filename), "utf8")).toBe(first.content);
  expect(await readFile(join(source, second.filename), "utf8")).toBe(second.content);
  expect(await readFile(join(source, third.filename), "utf8")).toBe(third.content);
});
