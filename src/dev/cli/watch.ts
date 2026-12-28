import { once } from "node:events";
import { watch as fsWatch } from "node:fs";
import { dirname, join } from "node:path";
import type { Connect, Driver, FileSystem } from "../../runtime/ports/index.ts";
import {
  CatchUpFailedError,
  generateFromCatalog,
  withWatchLock,
  type GenerateResult,
} from "../generate/index.ts";
import type { OnInterrupt } from "../shadow/index.ts";
import {
  loadDefinitionInWorker,
  type LoadedDefinition,
  type LoadOptions,
} from "./definition-loader.ts";
import { directoryWatchers, type WatchDirectory } from "./directory-watchers.ts";
import { runLoop } from "./run-loop.ts";
import { watchChanges, type WatchChanges } from "./watch-changes.ts";

/** One run of `generate --watch`, as `report` receives it. */
export type WatchRun = {
  /** The paths whose change started the run, empty for the run at start. */
  readonly changes: readonly string[];
  readonly startedAt: Date;
  readonly durationMs: number;
} & (
  | { readonly ok: true; readonly result: GenerateResult }
  | { readonly ok: false; readonly error: unknown }
);

export type WatchOptions = {
  /** The Dev database's pool. The watcher lock holds one connection, and each run takes another. */
  readonly driver: Driver;
  readonly connect: Connect;
  readonly fileSystem: FileSystem;
  /** The Definition file, as an absolute path. */
  readonly definition: string;
  /** The migrations folder, as an absolute path. */
  readonly migrations: string;
  readonly trackingSchema: string;
  readonly strict?: { readonly config: string };
  readonly log?: (line: string) => void;
  readonly onInterrupt?: OnInterrupt;
  /** Stops watching. It ends a Definition load or a lock wait in progress; the rest of a run goes on. */
  readonly signal: AbortSignal;
  /** How often to check the session holding the watcher lock, in milliseconds. */
  readonly lockPingMs?: number | undefined;
  /** Called once, when the watcher lock is held and the first run is about to start. */
  readonly onWatching?: (() => void) | undefined;
  /**
   * Receives every run that ends, the one in flight when `signal` aborts included, before `watch`
   * settles. After the abort, a failed run reports only a failed catch-up: an earlier failure, such as
   * an abandoned Definition load or lock wait, wrote nothing.
   */
  readonly report: (run: WatchRun) => void;
  /** Loads the Definition, by default in a fresh Worker. */
  readonly load?: (file: string, options: LoadOptions) => Promise<LoadedDefinition>;
  /** Writes and replays the Current migration, by default with `generateFromCatalog`. */
  readonly generate?: typeof generateFromCatalog;
  /** Watches one directory, by default with `fs.watch`. */
  readonly watchDirectory?: WatchDirectory;
};

/** The options once `watch` has filled in the real functions. */
type WiredOptions = WatchOptions & Required<Pick<WatchOptions, "generate" | "watchDirectory">>;

// How long the files stay unchanged before a run starts (ADR-0032).
const QUIET_MS = 100;

// How often watch looks at the files without an event: a busy macOS drops events for good, and a
// save can land before its folder is watched (#1039).
const LOOK_MS = 250;

/**
 * Runs generate once, then again after each change to the Definition's module graph or the
 * migrations folder, until `signal` aborts (ADR-0032). Each run loads the Definition in a fresh
 * Worker and takes the Dev and migrator locks for its own length only. A failed run keeps the last
 * good Dev database, and watching goes on. Refuses at start while another watcher holds the
 * watcher lock. When the lock's session fails, stops as an abort does and rejects with a
 * lost-lock error.
 */
export function watch(options: WatchOptions): Promise<void> {
  const wired = { generate: generateFromCatalog, watchDirectory: fsWatch, ...options };
  return withWatchLock(
    options.driver,
    // A lost lock stops everything an abort stops.
    (lost) => watchLocked({ ...wired, signal: AbortSignal.any([options.signal, lost]) }),
    { pingMs: options.lockPingMs },
  );
}

/** What watch carries from one run to the next. */
type WatchState = {
  /** The files whose folders are watched, and the only ones whose events count there: the module graph, or after a failed load the Definition and the files it reached. */
  files: ReadonlySet<string>;
};

async function watchLocked(options: WiredOptions): Promise<void> {
  const { migrations, signal } = options;
  const state: WatchState = { files: new Set([options.definition]) };
  const changes = watchChanges(options.fileSystem, migrations);
  const watchers = directoryWatchers(options.watchDirectory, (directory, filename) => {
    const path = filename === null ? directory : join(directory, filename);
    // Linux can give a folder made again its old inode number, so the inode alone can't tell.
    if (path === migrations) watchers.forget(migrations);
    if (counts(state, migrations, directory, path)) loop.changed();
  });
  // The migrations folder's parent too: a watcher follows the folder's inode on Linux, so only
  // the parent sees the folder deleted and made again, as a checkout can.
  const directories = (): string[] => [
    migrations,
    dirname(migrations),
    ...[...state.files].map((file) => dirname(file)),
  ];
  const run = async (): Promise<void> => {
    const look = await changes.look(state.files);
    if (look === "changing") loop.changed();
    else if (look !== "unchanged") await runOnce(options, state, changes, look);
    if (!signal.aborted) watchers.rebuild(directories());
  };

  watchers.rebuild(directories());
  options.onWatching?.();
  const loop = runLoop({ run, quietMs: QUIET_MS });
  const looking = setInterval(() => {
    loop.changed();
  }, LOOK_MS);
  if (!signal.aborted) await once(signal, "abort");
  clearInterval(looking);
  watchers.close();
  await loop.stop();
}

/**
 * Whether an event at `path` in `directory` prompts a look: any event in the migrations folder or
 * on the folder itself, and in a module folder one on a file of the graph.
 */
function counts(state: WatchState, migrations: string, directory: string, path: string): boolean {
  if (directory === migrations || path === migrations) return true;
  return state.files.has(path);
}

/** One run for the `paths` that changed: loads the Definition, generates, and reports. */
async function runOnce(
  options: WiredOptions,
  state: WatchState,
  changes: WatchChanges,
  paths: readonly string[],
): Promise<void> {
  const startedAt = new Date();
  const started = performance.now();
  const timing = () => ({ changes: paths, startedAt, durationMs: performance.now() - started });
  try {
    const loaded = await loadGraph(options, state);
    const result = await options.generate({ ...options, definition: loaded });
    await changes.ran(state.files, result);
    options.report({ ...timing(), ok: true, result });
  } catch (error) {
    // A failed catch-up still left `current.sql` as generate settled it.
    const generated = error instanceof CatchUpFailedError ? error.generated : undefined;
    await changes.ran(state.files, generated);
    if (!options.signal.aborted || generated !== undefined)
      options.report({ ...timing(), ok: false, error });
  }
}

/** Loads the Definition in a fresh Worker and records its module graph in `state`. */
async function loadGraph(options: WatchOptions, state: WatchState): Promise<LoadedDefinition> {
  const { definition, signal, load = loadDefinitionInWorker } = options;
  try {
    const loaded = await load(definition, { signal });
    state.files = new Set(loaded.files);
    return loaded;
  } catch (error) {
    // Keep watching an import that broke, so a fix to it starts the next run.
    state.files = new Set([definition, ...filesOf(error)]);
    throw error;
  }
}

/** The module graph a failed load resolved before it failed, which its error carries. */
function filesOf(error: unknown): string[] {
  const files: unknown = error instanceof Error ? Reflect.get(error, "files") : undefined;
  return Array.isArray(files) ? files.filter((file) => typeof file === "string") : [];
}
