import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { generateFromCatalog } from "../generate/index.ts";
import type { LoadedDefinition } from "./definition-loader.ts";
import {
  keepCurrent,
  loaded,
  readOnlyFiles,
  useWatchFolders,
} from "./watch-directories.test-helper.ts";

const folders = useWatchFolders();

describe("watch and late events", () => {
  it("skips an event for a write from before the first run", async () => {
    writeFileSync(join(folders.app, "definition.ts"), "saved\n");
    const { runs } = await folders.start();

    await folders.change(folders.app, "definition.ts");

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[]]);
  });

  it("names only the file that changed when late events come with its own", async () => {
    const users = join(folders.tables, "users.ts");
    const definition = join(folders.app, "definition.ts");
    writeFileSync(definition, "saved\n");
    writeFileSync(users, "saved\n");
    const { runs } = await folders.start({
      load: () => Promise.resolve(loaded(definition, users)),
    });

    folders.fsWatch.on(folders.app)[0]!.change("definition.ts");
    folders.fsWatch.on(folders.parent)[0]!.change("migrations");
    await folders.save(folders.tables, "users.ts");

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [users]]);
  });

  it("skips an event on a migrations folder nobody touched, but watches it afresh", async () => {
    const { runs } = await folders.start();

    await folders.change(folders.parent, "migrations");

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[]]);
    expect(folders.fsWatch.on(folders.migrations).map(({ open }) => open)).toStrictEqual([
      false,
      true,
    ]);
  });

  it("runs while events keep coming for a file the Definition doesn't import", async () => {
    const definition = join(folders.app, "definition.ts");
    const { runs } = await folders.start();
    const logging = setInterval(() => {
      folders.fsWatch.on(folders.app)[0]!.change("app.log");
    }, 90);

    writeFileSync(definition, "saved\n");
    await vi.advanceTimersByTimeAsync(1000);
    clearInterval(logging);

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [definition]]);
  });
});

describe("watch and lost events", () => {
  it("runs on a save that no event reported while the migrations folder was unwatched", async () => {
    const saved = join(folders.migrations, "000001-users.sql");
    const generate = vi.fn<typeof generateFromCatalog>(keepCurrent);
    const { runs } = await folders.start({ generate });
    generate.mockImplementationOnce((options) => {
      folders.fsWatch.on(folders.parent)[0]!.change("migrations");
      writeFileSync(saved, "saved\n");
      return keepCurrent(options);
    });

    await folders.save(folders.app, "definition.ts");
    await vi.advanceTimersByTimeAsync(450);

    expect(runs.map(({ changes }) => changes)).toStrictEqual([
      [],
      [join(folders.app, "definition.ts")],
      [saved],
    ]);
  });

  it("runs on a save to a new import before its folder was watched", async () => {
    const users = join(folders.tables, "users.ts");
    writeFileSync(users, "before\n");
    const graph = loaded(join(folders.app, "definition.ts"), users);
    const load = vi
      .fn<() => Promise<LoadedDefinition>>(() => Promise.resolve(graph))
      .mockImplementationOnce(() => {
        // Linux stamps a file with a clock that lags a few milliseconds.
        const now = Date.now();
        do writeFileSync(users, "after\n");
        while (statSync(users).ctimeMs < now);
        return Promise.resolve(graph);
      });
    const { runs } = await folders.start({ load });
    await vi.advanceTimersByTimeAsync(1000);

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [users]]);
  });

  it("runs on a save that no event reports", async () => {
    const definition = join(folders.app, "definition.ts");
    const { runs } = await folders.start();
    await vi.advanceTimersByTimeAsync(1000);

    writeFileSync(definition, "saved\n");
    await vi.advanceTimersByTimeAsync(450);

    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], [definition]]);
  });

  it("waits until a save of many files is over, though no event reports any", async () => {
    const definition = join(folders.app, "definition.ts");
    const { runs } = await folders.start();
    const saved = [definition];
    writeFileSync(definition, "saved\n");
    const saving = setInterval(() => {
      const file = join(folders.migrations, `00000${saved.length}-users.sql`);
      writeFileSync(file, "select 1;\n");
      saved.push(file);
    }, 90);

    await vi.advanceTimersByTimeAsync(720);
    clearInterval(saving);
    expect(runs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);

    expect(saved).toHaveLength(9);
    expect(runs.map(({ changes }) => changes)).toStrictEqual([[], saved]);
  });

  it("reads no file while nothing changes", async () => {
    const readFile = vi.fn<() => Promise<string>>(() => Promise.resolve("select 1;\n"));
    await folders.start({ fileSystem: readOnlyFiles(readFile) });
    readFile.mockClear();

    await vi.advanceTimersByTimeAsync(1000);

    expect(readFile).not.toHaveBeenCalled();
  });

  it("reads its own write to current.sql once", async () => {
    const readFile = vi.fn<() => Promise<string>>(() => Promise.resolve("select 1;\n"));
    await folders.start({ fileSystem: readOnlyFiles(readFile) });
    readFile.mockClear();

    await folders.save(folders.migrations, "current.sql");
    await vi.advanceTimersByTimeAsync(1000);

    expect(readFile).toHaveBeenCalledTimes(1);
  });
});
