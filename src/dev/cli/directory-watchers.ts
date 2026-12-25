import { statSync } from "node:fs";

type DirectoryWatcher = {
  on(event: "error", listener: (error: Error) => void): unknown;
  close(): void;
};

/** Watches one directory, as `fs.watch` does. */
export type WatchDirectory = (
  directory: string,
  listener: (event: string, filename: string | null) => void,
) => DirectoryWatcher;

type DirectoryWatchers = {
  /**
   * Watches each of `directories` that exists and no other. A directory it already watches keeps
   * its watcher, so an event still in flight isn't lost, unless the directory was recreated.
   */
  rebuild(directories: readonly string[]): void;
  /** Drops the watcher on `directory`, so the next rebuild watches it afresh. */
  forget(directory: string): void;
  close(): void;
};

type Watched = { readonly watcher: DirectoryWatcher; readonly inode: number };

/**
 * Non-recursive watchers, one per directory: a recursive watch on Linux goes deaf after a save
 * that renames over the file on Node before 24.22 (#767's research).
 */
export function directoryWatchers(
  watchDirectory: WatchDirectory,
  onEvent: (directory: string, filename: string | null) => void,
): DirectoryWatchers {
  const watched = new Map<string, Watched>();
  const unwatch = (directory: string): void => {
    watched.get(directory)?.watcher.close();
    watched.delete(directory);
  };
  const rewatch = (directory: string): void => {
    // A watcher follows the inode, so a directory deleted and made again needs a new one.
    const inode = statSync(directory, { throwIfNoEntry: false })?.ino;
    if (watched.get(directory)?.inode === inode) return;
    unwatch(directory);
    if (inode === undefined) return;
    const watcher = watchIfPresent(watchDirectory, directory, onEvent, () => {
      // A deleted directory can error its watcher; the next run watches it again if it's back.
      if (watched.get(directory)?.watcher === watcher) unwatch(directory);
    });
    if (watcher !== undefined) watched.set(directory, { watcher, inode });
  };
  return {
    rebuild(directories) {
      const wanted = new Set(directories);
      for (const directory of watched.keys()) if (!wanted.has(directory)) unwatch(directory);
      for (const directory of wanted) rewatch(directory);
    },
    forget: unwatch,
    close() {
      for (const directory of watched.keys()) unwatch(directory);
    },
  };
}

function watchIfPresent(
  watchDirectory: WatchDirectory,
  directory: string,
  onEvent: (directory: string, filename: string | null) => void,
  onError: () => void,
): DirectoryWatcher | undefined {
  try {
    const watcher = watchDirectory(directory, (_event, filename) => {
      onEvent(directory, filename);
    });
    watcher.on("error", onError);
    return watcher;
  } catch {
    // Deleted since it was found; the next run watches it again if it's back.
  }
  return undefined;
}
