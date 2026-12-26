import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const cli = useCliProject();
const { driver, url } = useTestDatabase();

it("previews a dbmate handoff in JSON and text without changing the Database or folders", async () => {
  const source = join(cli.dir, "source");
  const destination = join(cli.dir, "source-dbmate");
  const config = join(cli.dir, "smonndb.config.ts");
  const first = await writeMigration("000001-step.sql", undefined, "create table items (id int);");
  const second = await writeMigration(
    "000002-index.sql",
    first.hash,
    "create index concurrently items_id on items (id);",
    { noTransaction: true },
  );
  await mkdir(source);
  await mkdir(destination);
  await mkdir(join(destination, "000003-directory.sql"));
  await writeFile(join(source, first.filename), first.content);
  const dbUrl = new URL(url);
  dbUrl.searchParams.set("search_path", " handoff , public");
  await writeFile(
    config,
    `export default { definition: "./unused.ts", migrations: "./source", url: ${JSON.stringify(dbUrl.href)} };`,
  );
  await writeFile(join(destination, "README"), "keep");
  expect(await main(["migrate", "--config", config])).toBe(0);
  // The source signals Current state if the preview reads it outside a read-only transaction.
  await driver.execute(
    "create view smonn_db.current as select 'unexpected read-write transaction' as hash where current_setting('transaction_read_only') <> 'on'",
  );
  await writeFile(join(source, second.filename), second.content);
  const before = await driver.query("select * from smonn_db.migrations");
  const argv = [
    "eject",
    "dbmate",
    "--dbmate-dir",
    relative(process.cwd(), destination),
    "--config",
    config,
    "--dry-run",
  ];
  const start = cli.stdout.length;
  expect(await main([...argv, "--json"])).toBe(0);
  const json = cli.stdout.slice(start);
  expect(json.trimEnd()).not.toContain("\n");
  expect(JSON.parse(json)).toStrictEqual({
    command: "eject",
    ok: true,
    plan: {
      source: { directory: await realpath(source), table: '"smonn_db"."migrations"' },
      destination: {
        directory: await realpath(destination),
        tool: "dbmate",
        table: '"handoff"."schema_migrations"',
      },
      files: [
        {
          from: first.filename,
          to: first.filename,
          version: "000001",
          status: "applied",
          action: "write",
          content: "-- migrate:up\ncreate table items (id int);\n\n-- migrate:down\n",
        },
        {
          from: second.filename,
          to: second.filename,
          version: "000002",
          status: "pending",
          action: "write",
          content:
            "-- migrate:up transaction:false\ncreate index concurrently items_id on items (id);\n\n-- migrate:down\n",
        },
      ],
      bookkeeping: { createSchema: '"handoff"', createTable: true, insertVersions: ["000001"] },
      losses: [
        "Applied timestamps are not carried over.",
        "dbmate does not enforce the source hash chain.",
      ],
    },
  });
  const textStart = cli.stdout.length;
  expect(await main(argv)).toBe(0);
  const output = cli.stdout.slice(textStart);
  expect(output).toContain(`source ${await realpath(source)} ("smonn_db"."migrations")`);
  expect(output).toContain(
    `destination dbmate ${await realpath(destination)} ("handoff"."schema_migrations")`,
  );
  expect(output).toContain("write 000001-step.sql -> 000001-step.sql (applied, version 000001)");
  expect(output).toContain("write 000002-index.sql -> 000002-index.sql (pending, version 000002)");
  expect(output).toContain('create schema "handoff"\ncreate "handoff"."schema_migrations"');
  expect(output).toContain('insert versions 000001 into "handoff"."schema_migrations"');
  expect(output).toContain("loss: Applied timestamps are not carried over.");
  expect(output).toContain("loss: dbmate does not enforce the source hash chain.");
  expect(cli.stderr).toBe("");
  expect((await readdir(source)).toSorted()).toEqual([first.filename, second.filename]);
  expect(await readFile(join(source, first.filename), "utf8")).toBe(first.content);
  expect(await readFile(join(source, second.filename), "utf8")).toBe(second.content);
  expect((await readdir(destination)).toSorted()).toEqual(["000003-directory.sql", "README"]);
  expect(await readFile(join(destination, "README"), "utf8")).toBe("keep");
  expect(await driver.query("select * from smonn_db.migrations")).toEqual(before);
  expect(
    (
      await driver.query(
        "select to_regnamespace('handoff') as schema, to_regclass('handoff.schema_migrations') as tracking, to_regclass('public.items_id') as pending",
      )
    ).rows,
  ).toEqual([{ schema: null, tracking: null, pending: null }]);
});
