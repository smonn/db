import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { registerHooks, type ModuleHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { constants, runInThisContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  failingModule,
  loadDefinition,
  resolveNoting,
  type ModuleLoader,
} from "./definition-graph.ts";
import type { LoadedDefinition } from "./definition-loader.ts";

const registered = new Set<ModuleHooks>();

// Vitest rewrites `import()` to its own module runner, which skips Node's hooks and reports other
// errors. This one is Node's own, as in the Worker.
const loader: ModuleLoader = {
  // Vitest fails the run on a real unhandled rejection, so a test plays one.
  process: { once: () => {} },
  async importDefault(file) {
    const url = JSON.stringify(pathToFileURL(file).href);
    const value: unknown = await runInThisContext(`import(${url}).then((m) => m.default)`, {
      importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    });
    return value;
  },
  registerHooks(options) {
    const hooks = registerHooks(options);
    registered.add(hooks);
    return {
      deregister() {
        hooks.deregister();
        registered.delete(hooks);
      },
    };
  },
};

const load = (file: string): Promise<LoadedDefinition> => loadDefinition(file, loader);

describe("loadDefinition", () => {
  let dir: string;

  beforeEach(async () => {
    // The resolve hook reports real paths, and macOS links the temp folder elsewhere.
    dir = await realpath(await mkdtemp(join(tmpdir(), "smonn-db-graph-")));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function write(file: string, source: string): Promise<string> {
    const path = join(dir, file);
    await writeFile(path, source);
    return path;
  }

  it("returns what the Definition declares and the files it imports outside node_modules", async () => {
    await mkdir(join(dir, "node_modules/helper"), { recursive: true });
    await write("node_modules/helper/index.js", "module.exports = {};\n");
    const names = await write("names.ts", `export const schema: string = "app";\n`);
    const file = await write(
      "definition.ts",
      `import "node:path";
import "helper";
import { schema } from "./names.ts";
export default { [schema]: {} };
`,
    );

    const loaded = await load(file);

    expect(loaded.schemas).toStrictEqual(["app"]);
    expect(loaded.renames).toStrictEqual([]);
    expect(loaded.files).toStrictEqual([file, names]);
  });

  it("names the module that throws, and keeps its error and the files resolved so far", async () => {
    const table = await write("users.ts", `// users\nthrow new Error("bad table");\n`);
    const file = await write("definition.ts", `import "./users.ts";\nexport default {};\n`);

    await expect(load(file)).rejects.toMatchObject({
      message: `${relative(process.cwd(), table)}:2: bad table`,
      cause: { message: "bad table" },
      files: [file, table],
    });
  });

  it("names the line that calls a package throwing below the frames Node keeps", async () => {
    await mkdir(join(dir, "node_modules/helper"), { recursive: true });
    await write(
      "node_modules/helper/index.js",
      `exports.check = function check(n) {
  if (n === 0) throw new Error("too deep");
  check(n - 1);
};
`,
    );
    const table = await write("users.ts", `import helper from "helper";\nhelper.check(100);\n`);
    const file = await write("definition.ts", `import "./users.ts";\nexport default {};\n`);
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 10;

    try {
      await expect(load(file)).rejects.toThrow(`${relative(process.cwd(), table)}:2: too deep`);
    } finally {
      Error.stackTraceLimit = limit;
    }
  });

  it("names the Definition file when what it throws has no stack", async () => {
    const file = await write("definition.ts", `throw "boom";\n`);

    await expect(load(file)).rejects.toMatchObject({
      message: `${relative(process.cwd(), file)}: boom`,
      cause: "boom",
      files: [file],
    });
  });

  it("keeps the message of an error whose stack the Definition set to null", async () => {
    const file = await write(
      "definition.ts",
      `throw Object.assign(new Error("bad table"), { stack: null });\n`,
    );

    await expect(load(file)).rejects.toMatchObject({
      message: `${relative(process.cwd(), file)}: bad table`,
      files: [file],
    });
  });

  it.each([
    ["while the import still runs", () => new Promise(() => {})],
    ["once the import is done", () => Promise.resolve({ public: {} })],
  ])("fails on a rejection nothing awaited %s", async (_when, importDefault) => {
    const loading = loadDefinition(join(dir, "definition.ts"), {
      ...loader,
      importDefault,
      process: {
        once(event, listener) {
          expect(event).toBe("unhandledRejection");
          setImmediate(listener, new Error("boom"));
        },
      },
    });

    await expect(loading).rejects.toMatchObject({ cause: { message: "boom" } });
  });

  it("keeps a relative import that doesn't exist yet among the files", async () => {
    const file = await write("definition.ts", `import "./users.ts";\nexport default {};\n`);

    await expect(load(file)).rejects.toMatchObject({
      files: [file, join(dir, "users.ts")],
    });
  });

  it("removes its resolve hook after a load and after a failed one", async () => {
    await load(await write("definition.ts", "export default {};\n"));
    expect(registered.size).toBe(0);

    const broken = await write("broken.ts", "export default null;\n");
    await expect(load(broken)).rejects.toBeInstanceOf(Error);
    expect(registered.size).toBe(0);
  });
});

describe("resolveNoting", () => {
  const missing = new Error("not found");

  /** The files noted when resolving `specifier` from `parentURL` fails. */
  function notedOnFailure(specifier: string, parentURL: string | undefined): string[] {
    const files = new Set<string>();
    const context = { conditions: [], importAttributes: {}, parentURL };
    expect(() =>
      resolveNoting(
        specifier,
        context,
        () => {
          throw missing;
        },
        files,
      ),
    ).toThrow(missing);
    return [...files];
  }

  it("returns what the next hook resolves and notes nothing itself", () => {
    const files = new Set<string>();
    const context = { conditions: [], importAttributes: {}, parentURL: "file:///db/definition.ts" };
    const resolved = { url: "file:///db/users.ts" };
    const nextResolve = vi.fn<Parameters<typeof resolveNoting>[2]>(() => resolved);

    expect(resolveNoting("./users.ts", context, nextResolve, files)).toBe(resolved);
    expect(nextResolve).toHaveBeenCalledExactlyOnceWith("./users.ts", context);
    expect([...files]).toStrictEqual([]);
  });

  it("notes the file a missing relative import names", () => {
    expect(notedOnFailure("../tables/users.ts", "file:///db/app/definition.ts")).toStrictEqual([
      "/db/tables/users.ts",
    ]);
  });

  it("notes nothing for a missing package", () => {
    expect(notedOnFailure("helper", "file:///db/definition.ts")).toStrictEqual([]);
  });

  it("notes nothing for a relative import from outside a file", () => {
    expect(notedOnFailure("./users.ts", "data:text/javascript,")).toStrictEqual([]);
    expect(notedOnFailure("./users.ts", undefined)).toStrictEqual([]);
  });
});

function withStack(stack: string | undefined): Error {
  return Object.assign(new Error("boom"), { stack });
}

describe("failingModule", () => {
  // A space tells a path from its URL, which encodes it.
  const definition = "/my db/definition.ts";
  const users = "/my db/users.ts";
  const orders = "/my db/orders.ts";
  const usersUrl = "file:///my%20db/users.ts";
  const graph = new Set([definition, users, orders]);

  it("picks the module of the top frame, given as a URL", () => {
    const error = withStack(
      `Error: boom\n    at ${usersUrl}:1:7\n    at file:///my%20db/definition.ts:2:1`,
    );

    expect(failingModule(error, graph)).toStrictEqual({ file: users, line: ":1" });
  });

  it("picks the module a syntax error opens with, given as a path", () => {
    const error = withStack(
      `${users}:12\nexport const users = ;\n\nSyntaxError: Expression expected`,
    );

    expect(failingModule(error, graph)).toStrictEqual({ file: users, line: ":12" });
  });

  it("goes by a module's first mention when the stack holds both its path and its URL", () => {
    const error = withStack(`${users}:2\n    at ${orders}:3:1\n    at ${usersUrl}:1:7`);

    expect(failingModule(error, graph)).toStrictEqual({ file: users, line: ":2" });
  });

  it("passes over a module that the message names without a line", () => {
    const error = withStack(`Error: ${orders}: not a table\n    at ${usersUrl}:4:7`);

    expect(failingModule(error, graph)).toStrictEqual({ file: users, line: ":4" });
  });

  it("finds the line of a module that the message names first without one", () => {
    const error = withStack(
      `Error: bad ${usersUrl}: nope\n    at ${usersUrl}:2:9\n    at file:///my%20db/definition.ts:3:1`,
    );

    expect(failingModule(error, graph)).toStrictEqual({ file: users, line: ":2" });
  });

  it("picks none when the stack names no module of the graph", () => {
    expect(failingModule(withStack("Error: boom\n    at node:fs:1:1"), graph)).toBeUndefined();
  });

  it("picks none for an error without a stack or a thrown value that isn't an error", () => {
    expect(failingModule(withStack(undefined), graph)).toBeUndefined();
    expect(failingModule(`${users}:1`, graph)).toBeUndefined();
  });
});
