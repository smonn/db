import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  advisoryLockHolderPid,
  useTestDatabase,
} from "../../adapters/postgres-js/test-database.test-helper.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

const cli = useCliProject();
const dev = useTestDatabase();

// The key a running `generate --watch` holds, taken here as a first watcher would.
const WATCH_LOCK_KEY = "766663292824";

const source = (path: string): string => pathToFileURL(join(import.meta.dirname, path)).href;

async function writeProject(): Promise<string> {
  await mkdir(join(cli.dir, "migrations"), { recursive: true });
  await writeFile(
    join(cli.dir, "definition.ts"),
    `import { defineDatabase } from "${source("../../runtime/definition/index.ts")}";\n\nexport default defineDatabase({ public: {} });\n`,
  );
  const config = join(cli.dir, "smonndb.config.ts");
  await writeFile(
    config,
    `import { defineConfig } from "${source("../config/index.ts")}";\n\nexport default defineConfig({ definition: "./definition.ts", migrations: "./migrations", url: ${JSON.stringify(dev.url)} });\n`,
  );
  return config;
}

describe("main generate --watch --json", () => {
  it("prints one locked failure and exits 1 while another watcher holds the lock", async () => {
    const config = await writeProject();

    await dev.driver.session(async (first) => {
      await first.query(`select pg_advisory_lock(${WATCH_LOCK_KEY})`);

      expect(await main(["generate", "--watch", "--json", "--config", config])).toBe(1);
    });

    expect(cli.stdout.endsWith("\n")).toBe(true);
    expect(cli.stdout.trimEnd()).not.toContain("\n");
    expect(JSON.parse(cli.stdout)).toStrictEqual({
      command: "generate",
      ok: false,
      error: {
        code: "locked",
        message: expect.stringContaining("another generate --watch holds") as unknown,
        lock: "watch",
      },
    });
    expect(cli.stderr).toBe("");
  });

  it("ends with a failed document and exits 1 when its lock's session ends", async () => {
    const config = await writeProject();
    const watching = main(["generate", "--watch", "--json", "--config", config]);
    await vi.waitFor(() => {
      expect(cli.stdout).toContain('"event":"run"');
    }, 20_000);

    const pid = await advisoryLockHolderPid(dev.driver, WATCH_LOCK_KEY);
    await dev.driver.query("select pg_terminate_backend($1::int)", [pid]);

    expect(await watching).toBe(1);
    const events = cli.stdout
      .trimEnd()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    // macOS can report a write made before the watchers started, so more than one run can report.
    expect(events.slice(0, -1)).toMatchObject([
      { event: "started" },
      ...events.slice(1, -1).map(() => ({ event: "run" })),
    ]);
    expect(events.length).toBeGreaterThan(2);
    expect(events.at(-1)).toStrictEqual({
      command: "generate",
      ok: false,
      error: {
        code: "failed",
        message: expect.stringContaining("lost the Dev database session") as unknown,
      },
    });
  });
});
