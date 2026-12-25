import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase } from "../../runtime/definition/index.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import type { Project } from "./project.ts";
import { watchGenerate } from "./watch-command.ts";
import { good } from "./watch-events.test-helper.ts";
import { watch, type WatchOptions } from "./watch.ts";

// The command's own part is what it hands watch and what it prints; watch.test.ts runs the real one.
vi.mock("./watch.ts", () => ({ watch: vi.fn<typeof watch>() }));

const db = useTestDatabase();
const cli = useCliProject();

function projectWith(overrides: Partial<Project> = {}): Project {
  return {
    definition: "./definition.ts",
    migrations: "./migrations",
    url: db.url,
    migrationsFolder: join(cli.dir, "migrations"),
    trackingSchema: "smonn_db",
    configPath: "app/smonndb.config.ts",
    definitionFile: join(cli.dir, "definition.ts"),
    loadDefinition: () => Promise.resolve(defineDatabase({ public: {} })),
    ...overrides,
  };
}

/** Runs the command with `during` in place of watching. */
async function watchWith(
  during: (options: WatchOptions) => void | Promise<void>,
  project: Project = projectWith(),
): Promise<void> {
  vi.mocked(watch).mockImplementationOnce(async (options) => {
    await during(options);
  });
  await watchGenerate(project, false);
}

describe("watchGenerate's color", () => {
  const streams = [process.stdout, process.stderr] as const;
  const original = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, "isTTY"));

  beforeEach(() => {
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("FORCE_COLOR", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const [index, stream] of streams.entries()) {
      const descriptor = original[index];
      if (descriptor === undefined) Reflect.deleteProperty(stream, "isTTY");
      else Object.defineProperty(stream, "isTTY", descriptor);
    }
  });

  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])("with stdout a TTY %s and stderr %s, colors the log: %s", async (stdout, stderr, colored) => {
    for (const [index, isTTY] of [stdout, stderr].entries()) {
      Object.defineProperty(streams[index], "isTTY", { value: isTTY, configurable: true });
    }

    await watchWith(({ report }) => {
      report(good(new Date(), []));
    });

    expect(cli.stdout).toContain("initial run");
    expect(cli.stdout.includes("\u001B[")).toBe(colored);
  });
});

describe("what watchGenerate hands watch", () => {
  it.each([
    [true, { config: "app/smonndb.config.ts" }],
    [false, undefined],
  ])("with the config's strict %s, strict is %j", async (strict, expected) => {
    const seen: WatchOptions["strict"][] = [];

    await watchWith((options) => {
      seen.push(options.strict);
    }, projectWith({ strict }));

    expect(seen).toStrictEqual([expected]);
  });

  it("keeps the server notices of the databases it connects to out of the output", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await watchWith(async ({ connect }) => {
      const connection = await connect(db.name);
      await connection.driver.execute("do $$ begin raise notice 'shadow notice'; end $$");
      await connection.close();
    });

    expect(log).not.toHaveBeenCalled();
  });
});

describe("watchGenerate and signals", () => {
  it("listens for SIGINT only while it watches", async () => {
    const before = process.listenerCount("SIGINT");
    const during: number[] = [];

    await watchWith(async () => {
      // The command registers its handler once watch has returned its promise.
      await Promise.resolve();
      during.push(process.listenerCount("SIGINT"));
    });

    expect(during).toStrictEqual([before + 1]);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });
});
