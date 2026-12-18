import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileSystem } from "../../runtime/ports/index.ts";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";

type Listener = (signal: NodeJS.Signals) => void;

const signals = vi.hoisted(() => {
  const listeners = new Set<Listener>();
  return {
    pid: 42,
    kill: vi.fn<(pid: number, signal: NodeJS.Signals) => void>(),
    on(_signal: NodeJS.Signals, listener: Listener): void {
      listeners.add(listener);
    },
    off(_signal: NodeJS.Signals, listener: Listener): void {
      listeners.delete(listener);
    },
    /** Sends SIGINT, as a Ctrl-C would. */
    interrupt(): void {
      for (const listener of listeners) listener("SIGINT");
    },
    /** Called on each write to `current.sql`, once the write is done. */
    onCurrentWritten: { current: (): void => {} },
  };
});

// The real process would die of the re-raised signal, so a fake one stands in.
vi.mock("./signals.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./signals.ts")>();
  return { onProcessInterrupt: () => actual.onProcessInterrupt(signals) };
});
vi.mock("../../adapters/node/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../adapters/node/index.ts")>();
  return {
    ...actual,
    nodeFileSystem: (): FileSystem => {
      const real = actual.nodeFileSystem();
      return {
        ...real,
        async writeFile(path, content) {
          await real.writeFile(path, content);
          if (path.endsWith("current.sql")) signals.onCurrentWritten.current();
        },
      };
    },
  };
});

const cli = useCliProject();
const dev = useTestDatabase();

afterEach(() => {
  signals.kill.mockClear();
  signals.onCurrentWritten.current = () => {};
});

const source = (path: string): string => pathToFileURL(join(import.meta.dirname, path)).href;

async function writeProject(url: string): Promise<string> {
  await mkdir(join(cli.dir, "migrations"), { recursive: true });
  await writeFile(
    join(cli.dir, "definition.ts"),
    `import { defineDatabase, defineTable } from "${source("../../runtime/definition/index.ts")}";\n\nexport default defineDatabase({ public: { widgets: defineTable((c) => ({ id: c.integer() })) } });\n`,
  );
  const config = join(cli.dir, "smonndb.config.ts");
  await writeFile(
    config,
    `import { defineConfig } from "${source("../config/index.ts")}";\n\nexport default defineConfig({ definition: "./definition.ts", migrations: "./migrations", url: ${JSON.stringify(url)} });\n`,
  );
  return config;
}

/** A server that accepts connections and never answers, so watch never gets its lock. */
async function silentServer(): Promise<{
  readonly port: number;
  readonly sockets: ReadonlySet<Socket>;
  close(): void;
}> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the server has no port");
  return {
    port: address.port,
    sockets,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

/** Runs watch, sends Ctrl-C once the first run has written `current.sql`, and waits for the re-raise. */
async function interruptFirstRun(args: readonly string[]): Promise<void> {
  const config = await writeProject(dev.url);
  signals.onCurrentWritten.current = () => {
    signals.interrupt();
  };
  const exited = main(["generate", "--watch", ...args, "--config", config]);
  await vi.waitFor(
    () => {
      expect(signals.kill).toHaveBeenCalledWith(42, "SIGINT");
    },
    { timeout: 20_000, interval: 20 },
  );
  expect(await exited).toBe(0);
}

describe("main generate --watch and Ctrl-C", () => {
  it("prints the report of the run in flight, then stopped", async () => {
    await interruptFirstRun([]);

    expect(cli.stdout.split("\n").slice(1)).toStrictEqual([
      expect.stringMatching(/^\d\d:\d\d:\d\d ok initial run \(\d+ ms\)$/u) as unknown,
      expect.stringMatching(/^ +wrote .*migrations\/current\.sql$/u) as unknown,
      "         reset the Dev database",
      expect.stringMatching(/^\d\d:\d\d:\d\d stopped$/u) as unknown,
      "",
    ]);
  });

  it("with --json, prints the run event of the run in flight, then stopped", async () => {
    await interruptFirstRun(["--json"]);

    const events = cli.stdout
      .trimEnd()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(events).toMatchObject([
      { event: "started" },
      { event: "run", ok: true, outcome: "initial" },
      { event: "stopped" },
    ]);
    expect(events).toHaveLength(3);
  });
  it("prints no stopped when Ctrl-C lands while watch is still connecting", async () => {
    const server = await silentServer();
    const config = await writeProject(`postgres://nobody@127.0.0.1:${server.port}/none`);
    const exited = main(["generate", "--watch", "--config", config]);
    await vi.waitFor(() => {
      expect(server.sockets.size).toBeGreaterThan(0);
    });

    signals.interrupt();
    await vi.waitFor(() => {
      expect(signals.kill).toHaveBeenCalledWith(42, "SIGINT");
    });

    expect(cli.stdout).toBe("");
    server.close();
    await exited;
  });
});
