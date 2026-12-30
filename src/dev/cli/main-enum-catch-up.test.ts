import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const db = useTestDatabase();
const project = useCliProject();
const configUrl = pathToFileURL(join(import.meta.dirname, "../config/index.ts")).href;
const definitionUrl = pathToFileURL(
  join(import.meta.dirname, "../../runtime/definition/index.ts"),
).href;

const ENUM_CATCH_UP_MESSAGE = `the Dev database didn't catch up, so it was left as it was: unsafe use of new value "y" of enum type public.mood
Add the label without using it yet and keep the old default. Run smonndb generate, then change the default to the new label and run smonndb generate again.`;

function writeMoodDefinition(labels: readonly string[], defaultMood: string): Promise<void> {
  return writeFile(
    join(project.dir, "definition.ts"),
    `import { defineDatabase, defineEnum, defineTable } from "${definitionUrl}";

const mood = defineEnum(${JSON.stringify(labels)});
export default defineDatabase({
  public: {
    mood,
    users: defineTable((c) => ({ id: c.integer(), mood: c.enum(mood).default("'${defaultMood}'") })),
  },
});
`,
  );
}

function generate(...options: string[]): Promise<number> {
  return main(["generate", "--config", join(project.dir, "smonndb.config.ts"), ...options]);
}

beforeEach(async () => {
  await db.driver.execute(
    "drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;",
  );
  await writeFile(
    join(project.dir, "smonndb.config.ts"),
    `import { defineConfig } from "${configUrl}";
export default defineConfig({
  definition: "./definition.ts",
  migrations: "./migrations",
  url: ${JSON.stringify(db.url)},
});
`,
  );
  await writeMoodDefinition(["x"], "x");
});

async function addNewEnumDefault(): Promise<void> {
  await db.driver.execute("insert into public.users (id) values (1)");
  await writeMoodDefinition(["x", "y"], "y");
}

it("explains how to use a new enum default while keeping the Dev data", async () => {
  expect(await generate()).toBe(0);
  const before = await db.driver.query("select hash from smonn_db.current");
  expect(before.rows).toHaveLength(1);

  await addNewEnumDefault();
  expect(await generate()).toBe(1);

  expect((await db.driver.query("select hash from smonn_db.current")).rows).toStrictEqual(
    before.rows,
  );
  expect((await db.driver.query("select id, mood from public.users")).rows).toStrictEqual([
    { id: 1, mood: "x" },
  ]);
  expect(project.stderr).toBe(`${ENUM_CATCH_UP_MESSAGE}\n`);

  await writeMoodDefinition(["x", "y"], "x");
  expect(await generate()).toBe(0);
  await writeMoodDefinition(["x", "y"], "y");
  expect(await generate()).toBe(0);
  await db.driver.execute("insert into public.users (id) values (2)");
  const after = await db.driver.query("select id, mood from public.users order by id");
  expect(after.rows).toStrictEqual([
    { id: 1, mood: "x" },
    { id: 2, mood: "y" },
  ]);
});

it("prints the enum catch-up failure and its recovery steps as JSON", async () => {
  expect(await generate()).toBe(0);
  await addNewEnumDefault();
  const stdout = project.stdout.length;

  expect(await generate("--json")).toBe(1);

  expect(JSON.parse(project.stdout.slice(stdout))).toMatchObject({
    command: "generate",
    ok: false,
    error: { code: "catch_up_failed", message: ENUM_CATCH_UP_MESSAGE },
  });
  expect(project.stderr).toBe("");
});
