import { rename, symlink, unlink, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { containsDirectory } from "./eject-command.ts";
import { first, second, tracking, useEjectProject } from "./eject-project.test-helper.ts";
import { main } from "./main.ts";

const { driver, url } = useTestDatabase();
const { cli, source, config, args, refusal, recordApplied } = useEjectProject(driver, url);

it("refuses to eject without --dry-run before loading project config", async () => {
  const argv = args();
  await writeFile(config(), "throw new Error('config loaded');");
  expect(await main(argv)).toBe(1);
  expect(JSON.parse(cli.stdout)).toStrictEqual({
    command: "eject",
    ok: false,
    error: { code: "failed", message: "eject is available only as a dry run; pass --dry-run" },
  });
});

it.each([
  { flags: [], message: "eject takes one argument, the tool" },
  { flags: ["dbmate", "extra"], message: "eject takes one argument, the tool" },
  { flags: ["unknown"], message: "unknown eject tool unknown" },
  { flags: ["dbmate"], message: "eject requires --dbmate-dir" },
  { flags: ["dbmate", "--dbmate-dir", ""], message: "eject requires --dbmate-dir" },
])("reports eject usage for $flags", async ({ flags, message }) => {
  expect(await main(["eject", ...flags, "--json"])).toBe(2);
  expect(JSON.parse(cli.stdout)).toStrictEqual({
    command: "eject",
    ok: false,
    error: { code: "usage", message },
  });
});

it("refuses a Current migration on disk", async () => {
  await writeFile(join(source(), "current.sql"), "");
  expect(await refusal()).toContain("current.sql is a Current migration");
});

it("refuses recorded Current state", async () => {
  await tracking.createCurrentTable(driver);
  await tracking.recordCurrent(driver, "recorded");
  expect(await refusal()).toContain('"eject_tracking"."current" records a Current migration');
});

it("reports failed for a missing header", async () => {
  await writeFile(join(source(), second.filename), "select 9;");
  expect(await refusal()).toBe(`${second.filename}: missing the --! Previous header`);
});

it("reports chain_broken for a changed body", async () => {
  await writeFile(join(source(), second.filename), `${second.content}select 9;\n`);
  expect(await refusal("chain_broken")).toContain(second.filename);
});

it("reports chain_broken for a missing file", async () => {
  await unlink(join(source(), first.filename));
  expect(await refusal("chain_broken")).toContain(`${second.filename}: sequence 1 is missing`);
});

it.each(["same", "ancestor", "descendant", "symlink ancestor"] as const)(
  "refuses overlapping folders at a %s path",
  async (overlap) => {
    const alias = join(cli.dir, "alias");
    await symlink(source(), alias);
    const dirs = {
      same: source(),
      ancestor: cli.dir,
      descendant: join(source(), "future", "dbmate"),
      "symlink ancestor": join(alias, "future", "dbmate"),
    };
    expect(await refusal("failed", dirs[overlap])).toContain("migration directories overlap");
  },
);

it.each([
  ["C:\\project\\source\\nested", true],
  ["c:\\PROJECT\\source", true],
  ["C:\\project\\source-dbmate", false],
  ["D:\\project\\source\\nested", false],
] as const)("checks Windows directory containment for %s", (directory, contained) => {
  expect(containsDirectory("C:\\project\\source", directory, win32)).toBe(contained);
});

it("refuses an absent source bookkeeping table", async () => {
  expect(await refusal()).toContain('source table "eject_tracking"."migrations" does not exist');
});

it.each([
  ["sequence = 3", "recorded sequence or previous hash", "chain_broken"],
  ["hash = 'different'", "now hashes to", "chain_broken"],
  ["previous_hash = hash", "recorded sequence or previous hash", "chain_broken"],
  ["status = 'started'", "source row is started", "failed"],
  ["status = 'failed'", "source row is failed", "failed"],
])("refuses a source row with %s", async (change, message, code) => {
  await tracking.ensureMigrationsTable(driver);
  await recordApplied(2);
  await driver.execute(`update eject_tracking.migrations set ${change} where sequence = 2`);
  const error = await refusal(code);
  expect(error).toContain(message);
  expect(error).toContain(second.filename);
});

it.each([
  "select 1;\n-- migrate:up",
  "select 1;\n--\tmigrate:down transaction:false",
  "select 1;\n--\n migrate:up\nselect 2;",
])("refuses a body containing a marker dbmate would read in %j", async (body) => {
  const file = await writeMigration(second.filename, first.hash, body);
  await writeFile(join(source(), second.filename), file.content);
  expect(await refusal()).toContain(`${second.filename}: body contains a dbmate migration marker`);
});

it("refuses filename order that differs from replay order", async () => {
  const renamed = "1-first.sql";
  await rename(join(source(), first.filename), join(source(), renamed));
  expect(await refusal()).toContain(`${renamed}: dbmate filename order differs from replay order`);
});
