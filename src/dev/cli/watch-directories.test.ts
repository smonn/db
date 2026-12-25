import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { QueryResult } from "../../runtime/ports/index.ts";
import { generateFromCatalog } from "../generate/index.ts";
import type { LoadedDefinition } from "./definition-loader.ts";
import { fsWatch } from "./fs-watch.test-helper.ts";
import {
  change,
  loaded,
  lockDriver,
  readOnlyFiles,
  useWatchFolders,
} from "./watch-directories.test-helper.ts";

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  watch: (await import("./fs-watch.test-helper.ts")).fsWatch.watch,
}));
// Generate needs a database; what it returns is all watch reads of it.
vi.mock("../generate/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../generate/index.ts")>()),
  generateFromCatalog: vi.fn<typeof generateFromCatalog>((options) =>
    Promise.resolve({
      path: join(options.migrations, "current.sql"),
      sql: "select 1;\n",
      file: "kept",
      devDatabase: { kind: "none" },
      hazards: [],
      hints: [],
    }),
  ),
}));

const folders = useWatchFolders();

describe("watch's directories", () => {
  it("watches the Definition's folder, the migrations folder, and its parent before the first run", async () => {
    const open: string[][] = [];

    await folders.start({
      onWatching: () => {
        open.push(fsWatch.openDirectories());
      },
    });

    expect(open).toStrictEqual([[folders.app, folders.parent, folders.migrations]]);
  });

  it("runs on an event that names no file, with the folder as the change", async () => {
    const { runs } = await folders.start();

    await change(folders.migrations, null);

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [folders.migrations]]);
  });

  it("runs when the parent names the migrations folder, and watches the folder afresh", async () => {
    const { runs } = await folders.start();

    await change(folders.parent, "migrations");

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [folders.migrations]]);
    expect(fsWatch.on(folders.migrations).map(({ open }) => open)).toStrictEqual([false, true]);
  });

  it("keeps the migrations folder's watcher on a change to anything else", async () => {
    const { runs } = await folders.start();

    await change(folders.app, "definition.ts");

    expect(runs).toHaveLength(2);
    expect(fsWatch.on(folders.migrations).map(({ open }) => open)).toStrictEqual([true]);
  });

  it("watches the folders of the files a failed load reached, and skips what isn't a path", async () => {
    const users = join(folders.tables, "users.ts");
    const { runs } = await folders.start({
      load: () => Promise.reject(Object.assign(new Error("boom"), { files: [42, users] })),
    });

    expect(fsWatch.openDirectories()).toStrictEqual([
      folders.app,
      folders.parent,
      folders.migrations,
      folders.tables,
    ]);
    await change(folders.tables, "users.ts");
    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [users]]);
  });

  it("keeps watching only the Definition's folder when a failed load names no files", async () => {
    await folders.start({ load: () => Promise.reject(new Error("boom")) });

    expect(fsWatch.openDirectories()).toStrictEqual([
      folders.app,
      folders.parent,
      folders.migrations,
    ]);
  });

  it("skips an event on a current.sql that generate kept and nobody changed since", async () => {
    const readFile = vi.fn<() => Promise<string>>(() => Promise.resolve("select 1;\n"));
    const { runs } = await folders.start({ fileSystem: readOnlyFiles(readFile) });
    readFile.mockClear();

    await change(folders.migrations, "current.sql");
    expect(readFile).toHaveBeenCalledTimes(1);
    await change(folders.app, "definition.ts");

    expect(runs.map(({ changes }) => changes)).toStrictEqual([
      [],
      [join(folders.app, "definition.ts")],
    ]);
  });
});

describe("watch's stop", () => {
  it("closes every watcher", async () => {
    const { stop } = await folders.start();

    await stop();

    expect(fsWatch.openDirectories()).toStrictEqual([]);
  });

  it("opens no watcher after a run that was in flight", async () => {
    const load = Promise.withResolvers<LoadedDefinition>();
    const { abort, watching } = await folders.start({ load: () => load.promise });

    abort();
    load.resolve(loaded(join(folders.tables, "users.ts")));
    await watching;

    expect(fsWatch.openDirectories()).toStrictEqual([]);
  });

  it("settles when the signal aborted before it started", async () => {
    const { watching } = await folders.start({ signal: AbortSignal.abort() });

    await expect(watching).resolves.toBeUndefined();
  });

  it("aborts the signal the Definition load got", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const { stop } = await folders.start({
      load: (_file, { signal }) => {
        signals.push(signal);
        return Promise.reject(new Error("boom"));
      },
    });
    expect(signals.map((signal) => signal?.aborted)).toStrictEqual([false]);

    await stop();

    expect(signals.map((signal) => signal?.aborted)).toStrictEqual([true]);
  });
});

describe("what watch passes on", () => {
  it("checks the watcher lock's session every lockPingMs", async () => {
    const ping = vi.fn<() => Promise<QueryResult>>(() => Promise.resolve({ rows: [], count: 0 }));
    await folders.start({ driver: lockDriver(ping), lockPingMs: 20 });

    await vi.advanceTimersByTimeAsync(20);

    expect(ping).toHaveBeenCalledTimes(1);
  });

  it("hands generate the strict, log, and onInterrupt options", async () => {
    const options = {
      strict: { config: "smonndb.config.ts" },
      log: () => {},
      onInterrupt: () => () => {},
    };

    await folders.start(options);

    expect(vi.mocked(generateFromCatalog)).toHaveBeenLastCalledWith(
      expect.objectContaining(options),
    );
  });
});
