import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import type { Driver, FileSystem, QueryResult, Session } from "../../runtime/ports/index.ts";
import type { GenerateFromCatalogOptions, GenerateResult } from "../generate/index.ts";
import type { LoadedDefinition } from "./definition-loader.ts";
import { fakeFsWatch, type FakeFsWatch } from "./fs-watch.test-helper.ts";
import { watch, type WatchOptions, type WatchRun } from "./watch.ts";

// Two looks 100 ms apart must agree before a run, and a periodic look can put the first one off.
const RUN_WITHIN_MS = 300;

type Started = {
  readonly runs: WatchRun[];
  readonly watching: Promise<void>;
  /** Aborts the signal without waiting for watch to settle. */
  readonly abort: () => void;
  readonly stop: () => Promise<void>;
};

type WatchFolders = {
  /** Stands in for `fs.watch`, afresh in each test. */
  readonly fsWatch: FakeFsWatch;
  /** Holds `definition.ts`. */
  readonly app: string;
  /** Holds nothing the Definition imports, unless a test's load says so. */
  readonly tables: string;
  readonly migrations: string;
  /** The parent of `migrations`. */
  readonly parent: string;
  /** Starts watch and lets its first run end, unless something holds that up. */
  start(overrides?: Partial<WatchOptions>): Promise<Started>;
  /** Reports an event in `directory`, whose newest watcher must be open, and lets any run it prompts end. */
  change(directory: string, filename: string | null): Promise<void>;
  /** Writes `filename` in `directory`, then reports it as `change` does, or as `reported`. */
  save(directory: string, filename: string, reported?: string | null): Promise<void>;
};

/**
 * Real folders under a fake `fs.watch` and fake timers, so each test decides every event. The clock
 * stays real, since watch compares it with the files' times.
 */
export function useWatchFolders(): WatchFolders {
  let root = "";
  let fsWatch = fakeFsWatch();
  const stops: (() => Promise<void>)[] = [];
  const folders: WatchFolders = {
    get fsWatch() {
      return fsWatch;
    },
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
    change: (directory, filename) => change(fsWatch, directory, filename),
    save: (...args) => save(fsWatch, ...args),
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    fsWatch = fakeFsWatch();
    root = mkdtempSync(join(tmpdir(), "smonn-db-watch-folders-"));
    for (const folder of [folders.app, folders.tables, folders.migrations]) {
      mkdirSync(folder, { recursive: true });
    }
  });

  afterEach(async () => {
    try {
      await Promise.all(stops.splice(0).map((stop) => stop()));
    } finally {
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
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
    generate: keepCurrent,
    watchDirectory: folders.fsWatch.watch,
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

/** Stands in for generate, which needs a database: `current.sql` already holds the right SQL. */
export function keepCurrent({ migrations }: GenerateFromCatalogOptions): Promise<GenerateResult> {
  return Promise.resolve({
    path: join(migrations, "current.sql"),
    sql: "select 1;\n",
    file: "kept",
    devDatabase: { kind: "none" },
    hazards: [],
    hints: [],
  });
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
export function readOnlyFiles(readFile: FileSystem["readFile"]): FileSystem {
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

async function change(
  fsWatch: FakeFsWatch,
  directory: string,
  filename: string | null,
): Promise<void> {
  const watcher = fsWatch.on(directory).at(-1);
  if (watcher?.open !== true) throw new Error(`nothing watches ${directory}`);
  watcher.change(filename);
  await vi.advanceTimersByTimeAsync(RUN_WITHIN_MS);
}

function save(
  fsWatch: FakeFsWatch,
  directory: string,
  filename: string,
  reported: string | null = filename,
): Promise<void> {
  writeFileSync(join(directory, filename), "saved\n");
  return change(fsWatch, directory, reported);
}
