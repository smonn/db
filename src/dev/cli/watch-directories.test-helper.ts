import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import type { Driver, FileSystem, QueryResult, Session } from "../../runtime/ports/index.ts";
import type { LoadedDefinition } from "./definition-loader.ts";
import { fsWatch } from "./fs-watch.test-helper.ts";
import { watch, type WatchOptions, type WatchRun } from "./watch.ts";

const QUIET_MS = 100;

type Started = {
  readonly runs: WatchRun[];
  readonly watching: Promise<void>;
  /** Aborts the signal without waiting for watch to settle. */
  readonly abort: () => void;
  readonly stop: () => Promise<void>;
};

type WatchFolders = {
  /** Holds `definition.ts`. */
  readonly app: string;
  /** Holds nothing the Definition imports, unless a test's load says so. */
  readonly tables: string;
  readonly migrations: string;
  /** The parent of `migrations`. */
  readonly parent: string;
  /** Starts watch and lets its first run end, unless something holds that up. */
  start(overrides?: Partial<WatchOptions>): Promise<Started>;
};

/** Real empty folders under a fake `fs.watch` and fake timers, so each test decides every event. */
export function useWatchFolders(): WatchFolders {
  let root = "";
  const stops: (() => Promise<void>)[] = [];
  const folders: WatchFolders = {
    get app() {
      return join(root, "app");
    },
    get tables() {
      return join(root, "tables");
    },
    get migrations() {
      return join(root, "db/migrations");
    },
    get parent() {
      return join(root, "db");
    },
    async start(overrides = {}) {
      const started = startWatch(folders, overrides);
      stops.push(started.stop);
      await vi.advanceTimersByTimeAsync(0);
      return started;
    },
  };

  beforeEach(() => {
    vi.useFakeTimers();
    root = mkdtempSync(join(tmpdir(), "smonn-db-watch-folders-"));
    for (const folder of [folders.app, folders.tables, folders.migrations]) {
      mkdirSync(folder, { recursive: true });
    }
  });

  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
    vi.useRealTimers();
    fsWatch.reset();
    rmSync(root, { recursive: true, force: true });
  });

  return folders;
}

function startWatch(folders: WatchFolders, overrides: Partial<WatchOptions>): Started {
  const runs: WatchRun[] = [];
  const controller = new AbortController();
  const definition = join(folders.app, "definition.ts");
  const abort = (): void => {
    controller.abort();
  };
  const watching = watch({
    driver: lockDriver(),
    connect: refuse,
    fileSystem: readOnlyFiles(() => Promise.resolve("select 1;\n")),
    definition,
    migrations: folders.migrations,
    trackingSchema: "smonn_db",
    signal: controller.signal,
    load: () => Promise.resolve(loaded(definition)),
    report: (run) => {
      runs.push(run);
    },
    ...overrides,
  });
  return {
    runs,
    watching,
    abort,
    async stop() {
      abort();
      await watching;
    },
  };
}

function refuse(): Promise<never> {
  return Promise.reject(new Error("watch isn't expected to call this"));
}

/** A Driver that grants the watcher lock, and answers each ping of its session with `ping`. */
export function lockDriver(
  ping: () => Promise<QueryResult> = () => Promise.resolve({ rows: [], count: 0 }),
): Driver {
  const session: Session = {
    query: (text) =>
      text.includes("pg_try_advisory_lock")
        ? Promise.resolve({ rows: [{ locked: true }], count: 1 })
        : ping(),
    execute: refuse,
    transaction: refuse,
  };
  return { ...session, session: (fn) => fn(session) };
}

/** Files that watch may only read, through `readFile`. */
export function readOnlyFiles(readFile: () => Promise<string>): FileSystem {
  return {
    readFile,
    list: refuse,
    mkdir: refuse,
    writeFile: refuse,
    rename: refuse,
    remove: refuse,
  };
}

/** What a load of an empty Definition returns, with `files` as its module graph. */
export function loaded(...files: string[]): LoadedDefinition {
  return { catalog: new Map(), schemas: [], renames: [], files };
}

/** Reports a change in `directory`, whose newest watcher must be open, and lets its run end. */
export async function change(directory: string, filename: string | null): Promise<void> {
  const watcher = fsWatch.on(directory).at(-1);
  if (watcher?.open !== true) throw new Error(`nothing watches ${directory}`);
  watcher.change(filename);
  await vi.advanceTimersByTimeAsync(QUIET_MS);
}
