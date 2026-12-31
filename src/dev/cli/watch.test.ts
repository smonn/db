import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { nodeFileSystem } from "../../adapters/node/index.ts";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { CatchUpFailedError } from "../generate/index.ts";
import { loadDefinitionInWorker } from "./definition-loader.ts";
import {
  errorOf,
  QUIET_FOR_MS,
  RUNTIME,
  useWatchProject,
  writeModule,
} from "./watch.test-helper.ts";

const db = useTestDatabase();
const project = useWatchProject(db);

describe("watch", () => {
  it("runs at start, then after a change to a module the Definition imports", async () => {
    const started = performance.now();
    const watching = project.startWatch();
    await watching.untilRuns(1);
    expect(watching.runs[0]).toMatchObject({ ok: true, changes: [] });
    expect(watching.runs[0]?.durationMs).toBeGreaterThan(0);
    expect(watching.runs[0]?.durationMs).toBeLessThanOrEqual(performance.now() - started);
    expect(await project.columnsOfWidgets()).toStrictEqual(["id"]);

    const run = await watching.runAfter(() =>
      project.writeTable("id: c.integer(), name: c.text()"),
    );

    expect(run).toMatchObject({ ok: true, changes: [join(project.dir, "tables/widgets.ts")] });
    expect(await project.columnsOfWidgets()).toStrictEqual(["id", "name"]);
  });

  it("reports the run in flight when the signal aborts, before it settles", async () => {
    const stopping: Promise<void>[] = [];
    const real = nodeFileSystem();
    const watching = project.startWatch({
      // The abort lands once generate holds its locks and has written current.sql.
      fileSystem: {
        ...real,
        async writeFile(path, content) {
          await real.writeFile(path, content);
          stopping.push(watching.stop());
        },
      },
    });
    await watching.watching;

    expect(watching.runs).toMatchObject([{ ok: true, result: { file: "written" } }]);
    await Promise.all(stopping);
    expect(await project.columnsOfWidgets()).toStrictEqual(["id"]);
  });

  it("reports no failed run the signal ended in its Definition load", async () => {
    const stopping: Promise<void>[] = [];
    const watching = project.startWatch({
      load: (file, options) => {
        stopping.push(watching.stop());
        return loadDefinitionInWorker(file, options);
      },
    });
    await watching.watching;
    await Promise.all(stopping);

    expect(watching.runs).toStrictEqual([]);
  });

  it("reports a failed catch-up in flight when the signal aborts", async () => {
    const written = { after: (): void => {} };
    const real = nodeFileSystem();
    const watching = project.startWatch({
      fileSystem: {
        ...real,
        async writeFile(path, content) {
          await real.writeFile(path, content);
          written.after();
        },
      },
    });
    await watching.runAfter(() => project.writeTable("id: c.integer(), name: c.text()"));
    await db.driver.execute("create view public.names as select name from public.widgets");
    const count = await watching.quiet();

    // Resolves once the run has written current.sql and stopped: no poll deadline to outrun.
    const stopped = new Promise<void>((resolve) => {
      written.after = () => {
        resolve(watching.stop());
      };
    });
    await project.writeTable("id: c.integer()");
    await stopped;

    expect(watching.runs).toHaveLength(count + 1);
    expect(errorOf(watching.runs.at(-1))).toBeInstanceOf(CatchUpFailedError);
  });

  it("calls onWatching once, before the first run reports", async () => {
    const events: string[] = [];

    project.startWatch({
      onWatching: () => {
        events.push("watching");
      },
      report: () => {
        events.push("report");
      },
    });
    await vi.waitFor(
      () => {
        expect(events).toContain("report");
      },
      { timeout: 20_000, interval: 20 },
    );

    expect(events.slice(0, 2)).toStrictEqual(["watching", "report"]);
    expect(events.filter((event) => event === "watching")).toHaveLength(1);
  });

  it("skips the event of its own write to current.sql, and runs on someone else's", async () => {
    const watching = project.startWatch();

    const run = await watching.runAfter(() =>
      project.writeTable("id: c.integer(), name: c.text()"),
    );
    expect(run).toMatchObject({ ok: true, result: { file: "written" } });
    expect(await watching.quiet()).toBe(watching.runs.indexOf(run) + 1);

    const current = join(project.migrations, "current.sql");
    const edited = await watching.runAfter(async () => {
      await writeFile(current, `${await readFile(current, "utf8")}-- note\n`);
    });
    expect(edited).toMatchObject({ ok: true, changes: [current] });
  });

  it("skips the event of its own write to current.sql when the Dev database fails to catch up", async () => {
    const watching = project.startWatch();
    await watching.runAfter(() => project.writeTable("id: c.integer(), name: c.text()"));
    await db.driver.execute("create view public.names as select name from public.widgets");

    const widgets = join(project.dir, "tables/widgets.ts");
    const before = await stat(widgets, { bigint: true });
    const failed = await watching.runAfter(() => project.writeTable("id: c.integer()"));

    expect(errorOf(failed)).toBeInstanceOf(CatchUpFailedError);
    expect(failed.changes).toStrictEqual([widgets]);
    const count = watching.runs.indexOf(failed) + 1;
    const after = await watching.quiet();
    const extra = watching.runs.slice(count);
    expect({ count: after, extra }).toStrictEqual({ count, extra: [] });
    expect((await stat(widgets, { bigint: true })).ino).not.toBe(before.ino);
  });

  it("skips the event of its own removal of current.sql", async () => {
    const watching = project.startWatch();
    const before = await stat(project.definition, { bigint: true });

    const run = await watching.runAfter(() =>
      writeModule(
        project.definition,
        `import { defineDatabase } from ${RUNTIME};\nexport default defineDatabase({ public: {} });\n`,
      ),
    );
    expect(run).toMatchObject({ ok: true, result: { file: "removed" } });

    expect(await watching.quiet()).toBe(watching.runs.indexOf(run) + 1);
    expect((await stat(project.definition, { bigint: true })).ino).not.toBe(before.ino);
  });

  it("fails a run that strict mode refuses, and keeps the Dev database", async () => {
    const watching = project.startWatch({ strict: { config: "smonndb.config.ts" } });
    await watching.quiet();
    const current = join(project.migrations, "current.sql");

    const refused = await watching.runAfter(() =>
      writeFile(current, "create table public.widgets (id integer, extra text);\n"),
    );

    expect(String(errorOf(refused))).toContain("strict mode, smonndb.config.ts");
    expect(await project.columnsOfWidgets()).toStrictEqual(["id"]);
  });

  it("keeps the last good Dev database after a failed run, and the next good run recovers", async () => {
    const watching = project.startWatch();

    const failed = await watching.runAfter(() =>
      writeFile(join(project.dir, "tables/widgets.ts"), "export const widgets = ;\n"),
    );
    expect(String(errorOf(failed))).toContain("tables/widgets.ts:1: Expression expected");
    expect(await project.columnsOfWidgets()).toStrictEqual(["id"]);

    const fixed = await watching.runAfter(() =>
      project.writeTable("id: c.integer(), name: c.text()"),
    );
    expect(fixed).toMatchObject({ ok: true });
    expect(await project.columnsOfWidgets()).toStrictEqual(["id", "name"]);
  });

  it("watches the migrations folder again once it is deleted and made again", async () => {
    const watching = project.startWatch();
    await watching.untilRuns(1);
    const current = join(project.migrations, "current.sql");
    const content = await readFile(current, "utf8");

    await watching.runAfter(async () => {
      await rm(project.migrations, { recursive: true });
      await mkdir(project.migrations);
      await writeFile(current, content);
    });
    const edited = await watching.runAfter(() => writeFile(current, `${content}-- note\n`));

    expect(edited).toMatchObject({ ok: true, changes: [current] });
  });

  it("ignores a file outside the module graph in a folder it watches", async () => {
    const watching = project.startWatch();
    const count = await watching.quiet();

    await writeFile(join(project.dir, "tables/notes.md"), "notes\n");
    await delay(QUIET_FOR_MS);

    expect(await watching.quiet()).toBe(count);
  });

  it("ignores any file in the migrations folder's parent, even while the graph is unknown", async () => {
    const migrations = join(project.dir, "db/migrations");
    await mkdir(migrations, { recursive: true });
    await writeFile(
      project.definition,
      `import { defineDatabase } from ${RUNTIME};
import { widgets } from "./tables/gone.ts";
export default defineDatabase({ public: { widgets } });
`,
    );
    const watching = project.startWatch({ migrations });
    const count = await watching.quiet();
    expect(errorOf(watching.runs[0])).toBeDefined();

    await writeFile(join(project.dir, "db/notes.md"), "notes\n");
    await delay(QUIET_FOR_MS);

    expect(await watching.quiet()).toBe(count);
  });

  it("ignores an unrelated file in a module folder after a failed load", async () => {
    await writeFile(
      project.definition,
      `import { defineDatabase } from ${RUNTIME};
import { widgets } from "./tables/gone.ts";
export default defineDatabase({ public: { widgets } });
`,
    );
    const watching = project.startWatch();
    const count = await watching.quiet();
    expect(errorOf(watching.runs[0])).toBeDefined();

    await writeFile(join(project.dir, "tables/.widgets.ts.swp"), "swap\n");
    await delay(QUIET_FOR_MS);

    expect(await watching.quiet()).toBe(count);
  });

  it("runs when an import that failed to resolve appears", async () => {
    const watching = project.startWatch();

    const failed = await watching.runAfter(() =>
      writeFile(
        project.definition,
        `import { defineDatabase } from ${RUNTIME};
import { widgets } from "./tables/gadgets.ts";
export default defineDatabase({ public: { widgets } });
`,
      ),
    );
    expect(String(errorOf(failed))).toContain("gadgets.ts");

    const fixed = await watching.runAfter(() =>
      writeFile(
        join(project.dir, "tables/gadgets.ts"),
        `import { defineTable } from ${RUNTIME};
export const widgets = defineTable((c) => ({ id: c.integer(), size: c.integer() }));
`,
      ),
    );
    expect(fixed).toMatchObject({ ok: true });
    expect(await project.columnsOfWidgets()).toStrictEqual(["id", "size"]);
  });
});
