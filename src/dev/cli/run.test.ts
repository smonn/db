import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  afterMigrationLockPolled,
  useTestDatabase,
} from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { withShadowDatabases } from "../shadow/index.ts";
import type { Project } from "./project.ts";
import { run, withDriver } from "./run.ts";

// Every other test here runs the real function; the sweep test swaps it once.
vi.mock("../shadow/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../shadow/index.ts")>();
  return {
    ...original,
    withShadowDatabases: vi.fn<typeof withShadowDatabases>(original.withShadowDatabases),
  };
});

const db = useTestDatabase();
const dev = useTestDatabase();

let folder: string;
let stderr: string;

beforeEach(async () => {
  previousHash = undefined;
  folder = await mkdtemp(join(tmpdir(), "smonn-db-run-"));
  await mkdir(join(folder, "migrations"));
  stderr = "";
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

function projectWith(overrides: Partial<Project> = {}): Project {
  return {
    definition: "./definition.ts",
    migrations: "./migrations",
    url: db.url,
    migrationsFolder: join(folder, "migrations"),
    trackingSchema: "smonn_db",
    configPath: "smonndb.config.ts",
    definitionFile: join(folder, "definition.ts"),
    loadDefinition: () => Promise.resolve(defineDatabase({ public: {} })),
    ...overrides,
  };
}

it("migrates into the config's trackingSchema, naming each file it applied", async () => {
  await writeMigrationFile("000001-first.sql", "select 1;\n");
  await writeMigrationFile("000002-second.sql", "select 2;\n");

  const outcome = await run(
    { name: "migrate", config: "c" },
    projectWith({ trackingSchema: "run_tracking" }),
  );

  expect(outcome).toStrictEqual({
    command: "migrate",
    ok: true,
    applied: ["000001-first.sql", "000002-second.sql"],
  });
  const { rows } = await db.driver.query(
    "select to_regclass('run_tracking.migrations') is not null as present",
  );
  expect(rows).toStrictEqual([{ present: true }]);
});

it("says there is nothing to apply when every file is recorded", async () => {
  await writeMigrationFile("000001-first.sql", "select 1;\n");
  const project = projectWith({ trackingSchema: "run_tracking_again" });
  await run({ name: "migrate", config: "c" }, project);

  expect(await run({ name: "migrate", config: "c" }, project)).toStrictEqual({
    command: "migrate",
    ok: true,
    applied: [],
  });
});

it("closes its connections once the command settles", async () => {
  const applicationName = "smonn_db_run_test_close";
  const url = new URL(db.url);
  url.searchParams.set("application_name", applicationName);

  await run({ name: "migrate", config: "c" }, projectWith({ url: url.href }));

  await vi.waitFor(async () => {
    const { rows } = await db.driver.query(
      "select count(*)::int as open from pg_stat_activity where application_name = $1",
      [applicationName],
    );
    expect(rows).toStrictEqual([{ open: 0 }]);
  });
});

it("cuts off a statement still running instead of waiting for it", async () => {
  let sleeping: Promise<unknown> | undefined;

  await withDriver(projectWith(), (driver) => {
    sleeping = driver.query("select pg_sleep(3)").catch((error: unknown) => error);
    return Promise.resolve();
  });

  expect(await sleeping).toBeInstanceOf(Error);
});

it("writes a commit's file and prints its path relative to the working directory", async () => {
  const definition = defineDatabase({
    public: { run_commits: defineTable((c) => ({ id: c.text().notNull() })) },
  });
  const project = projectWith({ url: dev.url, loadDefinition: () => Promise.resolve(definition) });
  await run({ name: "generate", watch: false, config: "c" }, project);

  const outcome = await run({ name: "commit", config: "c", slug: "first", accept: [] }, project);

  expect(outcome).toStrictEqual({
    command: "commit",
    ok: true,
    file: { path: `${relative(process.cwd(), join(folder, "migrations"))}/000001-first.sql` },
  });
});

it("refuses a hand edit's leftover under the config's strict key, and migrate ignores the key", async () => {
  const definition = defineDatabase({
    public: { run_strict: defineTable((c) => ({ id: c.text().notNull() })) },
  });
  const strict = projectWith({
    url: dev.url,
    strict: true,
    configPath: "app/smonndb.config.ts",
    loadDefinition: () => Promise.resolve(definition),
  });
  await writeFile(join(folder, "migrations", "current.sql"), "select 1;\n");

  const refusal = await run({ name: "generate", watch: false, config: "c" }, strict).catch(
    (error: unknown) => error,
  );
  expect(refusal).toHaveProperty("leftover", expect.stringContaining("the Shadow database"));
  expect(refusal).toHaveProperty(
    "message",
    expect.stringContaining(
      "error: current.sql leaves a difference from the Definition (strict mode, app/smonndb.config.ts):",
    ) as unknown,
  );
  await writeMigrationFile("000001-strict.sql", "select 1;\n");
  const migrated = await run(
    { name: "migrate", config: "c" },
    { ...strict, url: db.url, trackingSchema: "run_strict_tracking" },
  );
  expect(migrated).toStrictEqual({ command: "migrate", ok: true, applied: ["000001-strict.sql"] });

  const warned = await run(
    { name: "generate", watch: false, config: "c" },
    { ...strict, strict: false },
  );
  expect(warned).toMatchObject({
    command: "generate",
    file: { handEdited: true, leftover: expect.stringContaining("the Shadow database") as unknown },
  });
});

it("prints each line the Shadow sweep logs to stderr", async () => {
  // Stubbed, since every Shadow start in any file sweeps the shared cluster and could drop a
  // planted database first.
  vi.mocked(withShadowDatabases).mockImplementationOnce((_driver, _connect, _fn, options) => {
    options?.log?.('dropped stale database "smonn_db_shadow_1_0badc0de"');
    return Promise.reject(new Error("stop after the sweep"));
  });

  await expect(
    run({ name: "generate", watch: false, config: "c" }, projectWith({ url: dev.url })),
  ).rejects.toThrow("stop after the sweep");

  expect(stderr).toBe('dropped stale database "smonn_db_shadow_1_0badc0de"\n');
});

/** Runs `command` while another session holds the migrator's lock, which it lets go after a few polls. */
async function runWhileMigratorHoldsLock(command: Parameters<typeof run>[0]): Promise<void> {
  const definition = defineDatabase({
    public: { run_waits: defineTable((c) => ({ id: c.text().notNull() })) },
  });
  const project = projectWith({ url: dev.url, loadDefinition: () => Promise.resolve(definition) });
  await run({ name: "generate", watch: false, config: "c" }, project);
  stderr = "";
  await afterMigrationLockPolled(dev.driver, () => run(command, project));
}

it.each([
  ["generate", { name: "generate", watch: false, config: "c" }],
  ["commit", { name: "commit", config: "c", slug: "first", accept: [] }],
  ["reset", { name: "reset", config: "c", erase: true }],
] as const)("prints the migrator's lock line to stderr for %s", async (_name, command) => {
  await runWhileMigratorHoldsLock(command);

  expect(stderr).toBe("waiting for the migrator's lock\n");
});

it("keeps the Shadow replay's server notices out of the output", async () => {
  await writeMigrationFile(
    "000001-notice.sql",
    "do $$ begin raise notice 'shadow replay notice'; end $$;\n",
  );
  const log = vi.spyOn(console, "log").mockImplementation(() => {});

  await run({ name: "generate", watch: false, config: "c" }, projectWith({ url: dev.url }));

  expect(log).not.toHaveBeenCalled();
});

let previousHash: string | undefined;

async function writeMigrationFile(filename: string, sql: string): Promise<void> {
  const file = await writeMigration(filename, previousHash, sql);
  previousHash = file.hash;
  await writeFile(join(folder, "migrations", file.filename), file.content);
}
