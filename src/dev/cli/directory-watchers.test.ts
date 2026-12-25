import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { directoryWatchers } from "./directory-watchers.ts";
import { fsWatch, type FakeWatcher } from "./fs-watch.test-helper.ts";

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  watch: (await import("./fs-watch.test-helper.ts")).fsWatch.watch,
}));

let root: string;
let a: string;
let b: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "smonn-db-watchers-"));
  a = join(root, "a");
  b = join(root, "b");
  mkdirSync(a);
  mkdirSync(b);
});

afterEach(() => {
  fsWatch.reset();
  rmSync(root, { recursive: true, force: true });
});

/** Puts another directory at `path`, with an inode of its own, since both exist at once. */
function replace(path: string): void {
  const next = join(root, "next");
  mkdirSync(next);
  rmSync(path, { recursive: true });
  renameSync(next, path);
}

/** The only watcher opened on `directory` so far. */
function onlyWatcher(directory: string): FakeWatcher {
  const watchers = fsWatch.on(directory);
  expect(watchers).toHaveLength(1);
  return watchers[0]!;
}

describe("directoryWatchers", () => {
  it("reports an event with its directory and file name", () => {
    const events: unknown[] = [];
    directoryWatchers((...event) => {
      events.push(event);
    }).rebuild([a]);

    onlyWatcher(a).change("users.ts");

    expect(events).toStrictEqual([[a, "users.ts"]]);
  });

  it("keeps the watcher of a directory it already watches", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a]);

    watchers.rebuild([a, b]);

    expect(onlyWatcher(a).open).toBe(true);
    expect(fsWatch.openDirectories()).toStrictEqual([a, b]);
  });

  it("closes the watcher of a directory no longer wanted", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a, b]);

    watchers.rebuild([b]);

    expect(fsWatch.openDirectories()).toStrictEqual([b]);
  });

  it("closes the old watcher and opens a new one when the directory was replaced", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a]);
    replace(a);

    watchers.rebuild([a]);

    expect(fsWatch.on(a).map(({ open }) => open)).toStrictEqual([false, true]);
  });

  it("doesn't watch a missing directory, and closes the watcher of a deleted one", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a, join(root, "missing")]);
    rmSync(a, { recursive: true });

    watchers.rebuild([a, join(root, "missing")]);

    expect(onlyWatcher(a).open).toBe(false);
    expect(fsWatch.on(join(root, "missing"))).toStrictEqual([]);
  });

  it("tries again at the next rebuild when a directory can't be watched", () => {
    const watchers = directoryWatchers(() => {});
    fsWatch.failOnce();
    watchers.rebuild([a]);
    expect(fsWatch.openDirectories()).toStrictEqual([]);

    watchers.rebuild([a]);

    expect(fsWatch.openDirectories()).toStrictEqual([a]);
  });

  it("watches a forgotten directory afresh, though its inode is the same", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a]);

    watchers.forget(a);
    watchers.rebuild([a]);

    expect(fsWatch.on(a).map(({ open }) => open)).toStrictEqual([false, true]);
  });

  it("closes a watcher that errors, and watches its directory again at the next rebuild", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a]);

    onlyWatcher(a).fail(new Error("EPERM"));
    expect(fsWatch.openDirectories()).toStrictEqual([]);
    watchers.rebuild([a]);

    expect(fsWatch.on(a).map(({ open }) => open)).toStrictEqual([false, true]);
  });

  it("ignores an error from a watcher it already dropped", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a]);
    const dropped = onlyWatcher(a);
    watchers.forget(a);
    expect(() => {
      dropped.fail(new Error("EPERM"));
    }).not.toThrow();

    watchers.rebuild([a]);
    dropped.fail(new Error("EPERM"));

    expect(fsWatch.openDirectories()).toStrictEqual([a]);
  });

  it("closes every watcher", () => {
    const watchers = directoryWatchers(() => {});
    watchers.rebuild([a, b]);

    watchers.close();

    expect(fsWatch.openDirectories()).toStrictEqual([]);
  });
});
