import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMigrationsFolder, loadProject } from "./project.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "smonn-db-project-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeConfig(extra = ""): Promise<string> {
  const file = join(dir, "smonndb.config.ts");
  await writeFile(
    file,
    `export default { definition: "./definition.ts", migrations: "./migrations", url: "postgres://localhost/none"${extra} };\n`,
  );
  return file;
}

describe("loadProject", () => {
  it.each([
    ["", "smonn_db"],
    [`, trackingSchema: "app_tracking"`, "app_tracking"],
  ])("names the tracking schema for config extras %j", async (extra, expected) => {
    const project = await loadProject(await writeConfig(extra));

    expect(project.trackingSchema).toBe(expected);
  });

  it("resolves the migrations folder and loads the Definition against the config's folder", async () => {
    await writeFile(join(dir, "definition.ts"), `export default { public: {} };\n`);

    const project = await loadProject(await writeConfig());

    expect(project.migrationsFolder).toBe(join(dir, "migrations"));
    expect(await project.loadDefinition()).toMatchObject({ schemas: ["public"] });
  });

  it.each([
    ["null", "export default null;\n"],
    ["a string", `export default "definition";\n`],
    ["a number", "export default 5;\n"],
    ["a function", "export default () => ({});\n"],
    ["missing", "export const users = {};\n"],
  ])("refuses a Definition file whose default export is %s", async (_label, source) => {
    await writeFile(join(dir, "definition.ts"), source);
    const project = await loadProject(await writeConfig());

    await expect(project.loadDefinition()).rejects.toThrow(
      `${relative(process.cwd(), join(dir, "definition.ts"))} must export defineDatabase({ ... }) as its default export`,
    );
  });
});

describe("loadMigrationsFolder", () => {
  it("resolves the folder without needing a url", async () => {
    const file = join(dir, "smonndb.config.ts");
    await writeFile(
      file,
      `export default { definition: "./definition.ts", migrations: "./db/migrations", url: undefined };\n`,
    );

    expect(await loadMigrationsFolder(file)).toBe(join(dir, "db", "migrations"));
  });
});

describe("loadProject strict and configPath", () => {
  it("passes the strict key through and names the config file relative to the working directory", async () => {
    const file = await writeConfig(", strict: true");

    const project = await loadProject(file);

    expect(project.strict).toBe(true);
    expect(project.configPath).toBe(relative(process.cwd(), file));
  });
});
