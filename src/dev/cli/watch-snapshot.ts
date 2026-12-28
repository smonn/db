import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Tells two states of one path apart. `undefined` stands for a missing or unreadable path. */
type Stamp = string | undefined;
type Stamps = ReadonlyMap<string, Stamp>;

/**
 * What the files watch depends on looked like at one moment. A file event only says when to look:
 * macOS can report a write from before the watcher started, name a folder nobody touched, and drop
 * events for good while the machine is busy. Comparing snapshots tells what changed.
 */
export type WatchSnapshot = {
  readonly takenAt: number;
  /** The Definition's module graph. */
  readonly modules: Stamps;
  /** The migrations folder. */
  readonly folder: Stamp;
  /** Every entry of the migrations folder. */
  readonly entries: Stamps;
};

/** Differs from every stamp a file can have. */
const CHANGED = "changed";

export function takeSnapshot(files: Iterable<string>, migrations: string): WatchSnapshot {
  return {
    takenAt: Date.now(),
    modules: stampAll(files),
    folder: stamp(migrations),
    entries: stampEntries(migrations),
  };
}

/**
 * `snapshot` completed with what a run found: `files` as its module graph, and the migrations
 * folder if the run made it. A file it didn't have yet counts as changed if it was written since,
 * as the load may have read it before that.
 */
export function afterRun(
  snapshot: WatchSnapshot,
  files: Iterable<string>,
  migrations: string,
): WatchSnapshot {
  const { modules, takenAt } = snapshot;
  const stampNew = (file: string): Stamp => (writtenSince(file, takenAt) ? CHANGED : stamp(file));
  return {
    ...snapshot,
    folder: snapshot.folder ?? stamp(migrations),
    modules: new Map(
      [...files].map((file) => [file, modules.has(file) ? modules.get(file) : stampNew(file)]),
    ),
  };
}

/** The paths that differ between two snapshots of the same module graph and migrations folder. */
export function changedPaths(
  before: WatchSnapshot,
  after: WatchSnapshot,
  migrations: string,
): string[] {
  // A folder that appears matters only through what it holds, and generate makes a missing one.
  const remade = before.folder !== undefined && before.folder !== after.folder;
  return [
    ...differing(before.modules, after.modules),
    ...(remade ? [migrations] : []),
    ...differing(before.entries, after.entries),
  ];
}

function differing(before: Stamps, after: Stamps): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path));
}

function stampAll(paths: Iterable<string>): Stamps {
  return new Map([...paths].map((path) => [path, stamp(path)]));
}

function stampEntries(directory: string): Stamps {
  const stamps = new Map<string, Stamp>();
  try {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      stamps.set(path, stamp(path));
    }
  } catch {
    // A missing folder holds nothing.
  }
  return stamps;
}

function stamp(path: string): Stamp {
  try {
    const stat = statSync(path, { bigint: true });
    // Linux can give a folder made again its old inode, and a folder's ctime moves with its entries.
    if (!stat.isFile()) return `${stat.ino}:${stat.birthtimeNs}`;
    // Every write moves the ctime, which no tool can set back.
    return `${stat.ino}:${stat.ctimeNs}:${stat.size}`;
  } catch {
    // Missing or unreadable.
  }
  return undefined;
}

function writtenSince(file: string, time: number): boolean {
  try {
    return statSync(file).ctimeMs >= time;
  } catch {
    // Missing or unreadable, as `stamp` counts it.
  }
  return false;
}
