import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveBinary } from "dbmate";
import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const cli = useCliProject();
const { driver, url } = useTestDatabase();
const fresh = useTestDatabase();

function dbmate(database: string, directory: string, command: "up" | "status") {
  const dbUrl = new URL(database);
  dbUrl.searchParams.set("sslmode", "disable");
  return execFileSync(
    resolveBinary(),
    ["--url", dbUrl.href, "--migrations-dir", directory, "--no-dump-schema", command],
    { cwd: cli.dir, encoding: "utf8" },
  );
}

async function config(migrations: string, database: string, name = migrations) {
  const path = join(cli.dir, `${name}.config.ts`);
  await writeFile(
    path,
    `export default { definition: "./unused.ts", migrations: "./${migrations}", trackingSchema: "adopted", url: ${JSON.stringify(database)} };`,
  );
  return ["--config", path];
}

it("imports a partial dbmate history, migrates the remainder, and hands the split back to dbmate", async () => {
  const source = join(cli.dir, "dbmate");
  const committed = join(cli.dir, "committed");
  const original = "10_items.sql";
  const next = "20_insert.sql";
  const mixed = [
    "-- migrate:up",
    "create table items (id int);",
    "-- migrate:down",
    "-- migrate:up transaction:false",
    "create index concurrently items_id on items (id);",
    "-- migrate:down",
    "",
  ].join("\n");
  const pending = "-- migrate:up\ninsert into items values (7);\n-- migrate:down\n";
  await mkdir(source);
  await writeFile(join(source, original), mixed);
  dbmate(url, source, "up");
  await writeFile(join(source, next), pending);

  const flags = await config("committed", url);
  const handoff = ["import", "dbmate", "--dbmate-dir", source];
  expect(await main([...handoff, ...flags])).toBe(0);
  const readOnly = new URL(url);
  readOnly.searchParams.set("options", "-cdefault_transaction_read_only=on");
  expect(await main([...handoff, ...(await config("committed", readOnly.href, "repeat"))])).toBe(0);
  expect(await main(["verify", ...flags])).toBe(0);
  const [first, second, third] = ["000001-items.sql", "000002-items.sql", "000003-insert.sql"];
  expect(
    (await driver.query("select filename, status from adopted.migrations order by sequence")).rows,
  ).toEqual([
    { filename: first, status: "applied" },
    { filename: second, status: "applied" },
  ]);
  expect((await driver.query("select to_regclass('adopted.current') as marker")).rows).toEqual([
    { marker: null },
  ]);
  expect((await driver.query("select id from items")).rows).toEqual([]);
  expect(await main(["migrate", ...flags])).toBe(0);
  expect((await driver.query("select id from items")).rows).toEqual([{ id: 7 }]);
  expect(await readFile(join(source, original), "utf8")).toBe(mixed);
  expect(await readFile(join(source, next), "utf8")).toBe(pending);
  expect((await driver.query("select version from schema_migrations")).rows).toEqual([
    { version: "10" },
  ]);

  const replay = join(cli.dir, "replay");
  await mkdir(replay);
  await Promise.all(
    [first, second].map((file) => copyFile(join(committed, file), join(replay, file))),
  );
  const replayFlags = await config("replay", fresh.url);
  expect(await main(["migrate", ...replayFlags])).toBe(0);
  await copyFile(join(committed, third), join(replay, third));
  expect(
    (await fresh.driver.query("select to_regclass('public.schema_migrations') as ledger")).rows,
  ).toEqual([{ ledger: null }]);
  const ejected = join(cli.dir, "ejected");
  const start = cli.stdout.length;
  const eject = ["eject", "dbmate", "--dbmate-dir", ejected, ...replayFlags, "--json"];
  expect(await main(eject)).toBe(0);
  expect(JSON.parse(cli.stdout.slice(start))).toMatchObject({
    plan: { files: ["applied", "applied", "pending"].map((status) => ({ status })) },
  });
  const expected = `[X] ${first}\n[X] ${second}\n[ ] ${third}`;
  expect(dbmate(fresh.url, ejected, "status")).toContain(expected);
});
