import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { writeCurrent } from "../../runtime/internal/index.ts";
import {
  CatchUpFailedError,
  type generateFromCatalog,
  type GenerateResult,
} from "../generate/index.ts";
import { keepCurrent, readOnlyFiles, useWatchFolders } from "./watch-directories.test-helper.ts";
import { errorOf } from "./watch.test-helper.ts";
import type { WatchRun } from "./watch.ts";

const SQL = "select 1;\n";

const folders = useWatchFolders();
const definitionPath = (): string => join(folders.app, "definition.ts");
const currentPath = (): string => join(folders.migrations, "current.sql");

let content = "";
beforeAll(async () => {
  ({ content } = await writeCurrent(SQL));
});

/** Reads the disk at once, since fake timers don't wait for it. */
const disk = readOnlyFiles((path) => {
  try {
    return Promise.resolve(readFileSync(path, "utf8"));
  } catch {
    return Promise.resolve(undefined);
  }
});

/** Stands in for generate, and writes `current.sql` on every run. */
function write(): Promise<GenerateResult> {
  writeFileSync(currentPath(), content);
  return Promise.resolve({
    path: currentPath(),
    sql: SQL,
    file: "written",
    devDatabase: { kind: "none" },
    hazards: [],
    hints: [],
  });
}

/** Waits for `count` runs, whose hashing the fake timers don't wait for. */
async function untilRuns(runs: readonly WatchRun[], count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(runs.length).toBeGreaterThanOrEqual(count);
  });
}

describe("watch's own write to current.sql", () => {
  it("starts no run, even when macOS names the migrations folder with it", async () => {
    const generate = vi.fn<typeof generateFromCatalog>(write);
    const { runs } = await folders.start({ fileSystem: disk, generate });
    await untilRuns(runs, 1);

    folders.fsWatch.on(folders.parent)[0]!.change("migrations");
    folders.fsWatch.on(folders.migrations)[0]!.change("current.sql");
    await vi.advanceTimersByTimeAsync(1000);

    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("doesn't hide a module saved beside it, and isn't named with it", async () => {
    const generate = vi.fn<typeof generateFromCatalog>(write);
    const { runs } = await folders.start({ fileSystem: disk, generate });
    await untilRuns(runs, 1);
    generate.mockImplementationOnce(() => {
      const result = write();
      writeFileSync(definitionPath(), "again\n");
      folders.fsWatch.on(folders.app)[0]!.change("definition.ts");
      folders.fsWatch.on(folders.migrations)[0]!.change("current.sql");
      return result;
    });

    await folders.save(folders.app, "definition.ts");
    await untilRuns(runs, 3);
    await vi.advanceTimersByTimeAsync(1000);

    expect(generate).toHaveBeenCalledTimes(3);
    expect(runs.map(({ changes }) => changes)).toStrictEqual([
      [],
      [definitionPath()],
      [definitionPath()],
    ]);
  });

  it("doesn't hide an edit to current.sql right after it, though no event reports the edit", async () => {
    const generate = vi.fn<typeof generateFromCatalog>(write).mockImplementationOnce(() => {
      const result = write();
      writeFileSync(currentPath(), "select 2;\n");
      return result;
    });
    const { runs } = await folders.start({ fileSystem: disk, generate });

    await untilRuns(runs, 2);

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [currentPath()]]);
  });

  it("doesn't hide a new folder in place of the one the run just made", async () => {
    rmSync(folders.migrations, { recursive: true });
    const generate = vi.fn<typeof generateFromCatalog>(() => {
      mkdirSync(folders.migrations, { recursive: true });
      return write();
    });
    const { runs } = await folders.start({ fileSystem: disk, generate });
    await untilRuns(runs, 1);
    const next = join(folders.app, "next");
    mkdirSync(next);
    writeFileSync(join(next, "current.sql"), content);
    rmSync(folders.migrations, { recursive: true });
    renameSync(next, folders.migrations);

    await untilRuns(runs, 2);

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [folders.migrations]]);
  });

  it("starts no run when the catch-up after it failed", async () => {
    const generate = vi.fn<typeof generateFromCatalog>(async () => {
      throw new CatchUpFailedError(new Error("boom"), await write());
    });
    const { runs } = await folders.start({ fileSystem: disk, generate });
    await untilRuns(runs, 1);

    await vi.advanceTimersByTimeAsync(1000);

    expect(generate).toHaveBeenCalledTimes(1);
    expect(runs.map(({ ok }) => ok)).toStrictEqual([false]);
  });

  it("ignores late events for an overwrite before catch-up failed, then runs on an edit", async () => {
    writeFileSync(currentPath(), SQL);
    const generate = vi.fn<typeof generateFromCatalog>(keepCurrent);
    const { runs } = await folders.start({ fileSystem: disk, generate });
    await untilRuns(runs, 1);

    generate.mockImplementationOnce(async () => {
      throw new CatchUpFailedError(new Error("boom"), await write());
    });
    await folders.save(folders.app, "definition.ts");
    await untilRuns(runs, 2);
    await folders.change(folders.migrations, "current.sql");
    await folders.change(folders.parent, "migrations");

    expect(generate).toHaveBeenCalledTimes(2);
    expect(runs).toMatchObject([
      { ok: true, changes: [] },
      { ok: false, changes: [definitionPath()] },
    ]);
    expect(errorOf(runs[1])).toBeInstanceOf(CatchUpFailedError);

    await folders.save(folders.migrations, "current.sql");
    await vi.advanceTimersByTimeAsync(1000);

    expect(generate).toHaveBeenCalledTimes(3);
    expect(runs[2]).toMatchObject({ ok: true, changes: [currentPath()] });
  });
});

describe("current.sql after a run that failed before it wrote", () => {
  it("starts a run when saved again, even with the same content", async () => {
    writeFileSync(currentPath(), "saved\n");
    const { runs } = await folders.start({
      fileSystem: disk,
      load: () => Promise.reject(new Error("boom")),
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(runs).toHaveLength(1);

    await folders.save(folders.migrations, "current.sql");

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [currentPath()]]);
  });

  it("starts no run while nobody touches it", async () => {
    const { runs } = await folders.start({
      fileSystem: disk,
      generate: () => Promise.reject(new Error("boom")),
    });

    await folders.change(folders.migrations, "current.sql");
    await vi.advanceTimersByTimeAsync(1000);

    expect(runs).toHaveLength(1);
  });
});
