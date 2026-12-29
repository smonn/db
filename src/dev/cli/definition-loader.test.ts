import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { declaredRenames, definitionCatalog } from "../catalog/index.ts";
import { loadDefinitionInWorker, settledLoad } from "./definition-loader.ts";

const RUNTIME = JSON.stringify(join(import.meta.dirname, "../../runtime/index.ts"));

let dir: string;

beforeEach(async () => {
  // The resolve hook reports real paths, and macOS links the temp folder elsewhere.
  dir = await realpath(await mkdtemp(join(tmpdir(), "smonn-db-loader-")));
  await mkdir(join(dir, "tables"));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

async function write(file: string, source: string): Promise<string> {
  const path = join(dir, file);
  await writeFile(path, source);
  return path;
}

function users(columns: string): string {
  return `import { defineTable } from ${RUNTIME};
export const users = defineTable((c) => ({ ${columns} }));
`;
}

function definition(tables: string): string {
  return `import { defineDatabase } from ${RUNTIME};
import { users } from "./tables/users.ts";
export default defineDatabase({ ${tables} });
`;
}

/** Appends to `ticks` every few milliseconds for as long as the Worker runs. */
function ticking(ticks: string): string {
  return `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(ticks)}, ".");
setInterval(() => appendFileSync(${JSON.stringify(ticks)}, "."), 2);
`;
}

/** The size of `ticks` now and a moment later, equal once the Worker has ended. */
async function ticksNowAndLater(ticks: string): Promise<[number, number]> {
  const now = (await stat(ticks)).size;
  await delay(50);
  return [now, (await stat(ticks)).size];
}

const LOADED = { catalog: new Map(), schemas: ["public"], renames: [], files: [] };

/** Plays a Worker's events in an order or at a moment a real one hits too rarely to test. */
function standInWorker() {
  // oxlint-disable-next-line unicorn/prefer-event-target -- it stands in for a Worker, a Node EventEmitter.
  return Object.assign(new EventEmitter(), {
    terminate: vi.fn<() => Promise<number>>(() => Promise.resolve(0)),
  });
}

describe("loadDefinitionInWorker", () => {
  it("returns the Definition's Catalog, schema names, renames, and module graph", async () => {
    await write("tables/users.ts", users(`id: c.text().primaryKey().renamedFrom("key")`));
    const file = await write("definition.ts", definition(`app: { users }`));

    const loaded = await loadDefinitionInWorker(file);

    const expected = defineDatabase({
      app: { users: defineTable((c) => ({ id: c.text().primaryKey().renamedFrom("key") })) },
    });
    expect(loaded.catalog).toStrictEqual(definitionCatalog(expected));
    expect(loaded.schemas).toStrictEqual(["app"]);
    expect(loaded.renames).toStrictEqual(declaredRenames(expected));
    expect(loaded.renames).not.toHaveLength(0);
    expect(loaded.files.filter((path) => path.startsWith(dir))).toStrictEqual([
      file,
      join(dir, "tables/users.ts"),
    ]);
  });

  it("sees a change to the Definition file and to a module it imports on the next call", async () => {
    await write("tables/users.ts", users("id: c.text().primaryKey()"));
    const file = await write("definition.ts", definition(`public: { users }`));
    await loadDefinitionInWorker(file);

    await write("tables/users.ts", users("id: c.text().primaryKey(), name: c.text()"));
    await write("definition.ts", definition(`app: { users }`));
    const loaded = await loadDefinitionInWorker(file);

    const expected = defineDatabase({
      app: { users: defineTable((c) => ({ id: c.text().primaryKey(), name: c.text() })) },
    });
    expect(loaded.catalog).toStrictEqual(definitionCatalog(expected));
    expect(loaded.schemas).toStrictEqual(["app"]);
  });

  it("leaves imports from node_modules out of the module graph", async () => {
    await mkdir(join(dir, "node_modules/helper"), { recursive: true });
    await write("node_modules/helper/package.json", `{ "name": "helper", "main": "index.js" }`);
    await write("node_modules/helper/index.js", "exports.schema = 'app';\n");
    const file = await write(
      "definition.ts",
      `import helper from "helper";\nexport default { [helper.schema]: {} };\n`,
    );

    const loaded = await loadDefinitionInWorker(file);

    expect(loaded.schemas).toStrictEqual(["app"]);
    expect(loaded.files).toStrictEqual([file]);
  });

  it("ends the Worker once it has the result, even with a timer left running", async () => {
    const ticks = join(dir, "ticks");
    const file = await write("definition.ts", `${ticking(ticks)}export default { public: {} };\n`);

    await loadDefinitionInWorker(file);

    const [now, later] = await ticksNowAndLater(ticks);
    expect(later).toBe(now);
  });

  it("rejects with the Definition file named when it throws, and ends the Worker", async () => {
    const ticks = join(dir, "ticks");
    const file = await write(
      "definition.ts",
      `${ticking(ticks)}await new Promise((resolve) => setTimeout(resolve, 10));\nthrow new Error("boom");\n`,
    );

    const loading = loadDefinitionInWorker(file);

    await expect(loading).rejects.toThrow(`${relative(process.cwd(), file)}:5: boom`);
    await expect(loading).rejects.toMatchObject({ cause: { message: "boom" } });
    const [now, later] = await ticksNowAndLater(ticks);
    expect(later).toBe(now);
  });

  it("names the file and line of the failing call, not the Definition file importing it", async () => {
    const table = await write(
      "tables/users.ts",
      `import { defineTable, sql } from ${RUNTIME};
export const users = defineTable((c) => ({ id: c.text() }), (t) => ({ indexes: [{ columns: [t.id], where: sql\`\${t.id} = \${"x"}\` }] }));
`,
    );
    const file = await write("definition.ts", definition(`public: { users }`));

    await expect(loadDefinitionInWorker(file)).rejects.toThrow(
      `${relative(process.cwd(), table)}:2: The table's indexes takes column references`,
    );
  });

  it("fails on a broken table that defineDatabase never receives", async () => {
    await write("tables/users.ts", users("id: c.text().primaryKey()"));
    const file = await write(
      "definition.ts",
      `${definition("public: { users }")}import { defineTable } from ${RUNTIME};
defineTable((c) => ({ id: c.text() }), () => ({ indexes: [{ columns: [] }] }));
`,
    );

    await expect(loadDefinitionInWorker(file)).rejects.toThrow(
      `${relative(process.cwd(), file)}:5: The table's indexes lists no columns`,
    );
  });

  it("names the file and line that fail to parse", async () => {
    const table = await write("tables/users.ts", "// users\nexport const users = ;\n");
    const file = await write("definition.ts", definition(`public: { users }`));

    await expect(loadDefinitionInWorker(file)).rejects.toThrow(
      `${relative(process.cwd(), table)}:2: Expression expected`,
    );
  });

  it("treats a rejection that an imported file never awaited as a throw there", async () => {
    const check = await write("a.ts", `void (async () => { await 0; throw new Error("no"); })();`);
    const file = await write("definition.ts", `import "./a.ts";\nexport default { public: {} };`);
    const expected = { message: `${relative(process.cwd(), check)}:1: no`, files: [file, check] };
    await expect(loadDefinitionInWorker(file)).rejects.toMatchObject(expected);
  });

  it("returns the Catalog when the Worker errors after posting it", async () => {
    // A timer the Definition left can throw before terminate() lands.
    const worker = standInWorker();

    const loading = settledLoad(worker, "definition.ts", {});
    worker.emit("message", LOADED);
    worker.emit("error", new Error("late"));
    worker.emit("exit", 1);

    await expect(loading).resolves.toBe(LOADED);
  });

  it("stops its timeout and its signal listener once the Worker has ended", async () => {
    vi.useFakeTimers();
    const worker = standInWorker();
    const controller = new AbortController();

    const loading = settledLoad(worker, "definition.ts", { signal: controller.signal });
    worker.emit("message", LOADED);
    worker.emit("exit", 0);
    await loading;

    expect(vi.getTimerCount()).toBe(0);
    controller.abort();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it("rejects and ends the Worker when the Definition doesn't settle in time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ticks = join(dir, "ticks");
    const file = await write("definition.ts", `${ticking(ticks)}await new Promise(() => {});\n`);
    const timeoutMs = 8_000;

    // expect.poll advances the fake clock, so give polling less time than the loader.
    const loading = loadDefinitionInWorker(file, { timeoutMs });
    await expect.poll(async () => (await stat(ticks)).size, { timeout: 5_000 }).toBeGreaterThan(0);
    vi.advanceTimersByTime(timeoutMs);

    await expect(loading).rejects.toThrow(
      `${relative(process.cwd(), file)} didn't load within ${timeoutMs} ms`,
    );
    vi.useRealTimers();
    const [now, later] = await ticksNowAndLater(ticks);
    expect(later).toBe(now);
  });

  it("rejects and ends the Worker when the signal aborts", async () => {
    const ticks = join(dir, "ticks");
    const file = await write("definition.ts", `${ticking(ticks)}await new Promise(() => {});\n`);
    const controller = new AbortController();

    const loading = loadDefinitionInWorker(file, { signal: controller.signal });
    await expect.poll(async () => (await stat(ticks)).size, { timeout: 5_000 }).toBeGreaterThan(0);
    controller.abort(new Error("interrupted"));

    await expect(loading).rejects.toThrow(`stopped loading ${relative(process.cwd(), file)}`);
    await expect(loading).rejects.toMatchObject({ cause: { message: "interrupted" } });
    const [now, later] = await ticksNowAndLater(ticks);
    expect(later).toBe(now);
  });

  it("starts no Worker when the signal has already aborted", async () => {
    const ticks = join(dir, "ticks");
    const file = await write("definition.ts", `${ticking(ticks)}export default { public: {} };\n`);

    await expect(loadDefinitionInWorker(file, { signal: AbortSignal.abort() })).rejects.toThrow(
      `stopped loading ${relative(process.cwd(), file)}`,
    );
    await expect(stat(ticks)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the module graph it resolved when the load fails", async () => {
    await mkdir(join(dir, "new"));
    await write("new/table.ts", "export const users = ;\n");
    const file = await write(
      "definition.ts",
      `import { users } from "./new/table.ts";\nexport default { public: { users } };\n`,
    );

    await expect(loadDefinitionInWorker(file)).rejects.toMatchObject({
      files: [file, join(dir, "new/table.ts")],
    });
  });

  it("keeps a relative import that doesn't exist yet in the module graph", async () => {
    const file = await write(
      "definition.ts",
      `import { users } from "./tables/users.ts";\nexport default { public: { users } };\n`,
    );

    await expect(loadDefinitionInWorker(file)).rejects.toMatchObject({
      files: [file, join(dir, "tables/users.ts")],
    });
  });

  it("refuses a default export that isn't a Definition", async () => {
    const file = await write("definition.ts", "export default null;\n");
    await expect(loadDefinitionInWorker(file)).rejects.toThrow(
      `${relative(process.cwd(), file)} must export defineDatabase({ ... }) as its default export`,
    );
  });

  it("rejects when the Worker exits without a result", async () => {
    const file = await write("definition.ts", "process.exit(3);\n");

    // toThrow would pass on a rejection with undefined.
    await expect(loadDefinitionInWorker(file)).rejects.toMatchObject({
      message: `The Worker loading ${relative(process.cwd(), file)} exited with code 3 before returning its Catalog`,
    });
  });
});
