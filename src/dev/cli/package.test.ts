import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadDefinitionInWorker } from "./definition-loader.ts";
import { repo, run, usePackedPackage } from "./packed-package.test-helper.ts";
import { topLevelEffects } from "./top-level-effects.test-helper.ts";

function stringRecord(value: unknown, what: string): Record<string, string> {
  const isStrings =
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every((item) => typeof item === "string");
  if (!isStrings) throw new Error(`${what} is not a map of strings`);
  return Object.fromEntries(Object.entries(value));
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

// Imported by URL so the import-rule check, which cruises src/, doesn't follow it out of src/.
const config: unknown = await import(pathToFileURL(join(repo, "tsdown.config.ts")).href);
const entries = stringRecord(field(field(config, "default"), "entry"), "tsdown.config.ts entry");

const CONSUMER = `import {
  ChainBrokenError,
  defineDatabase,
  defineTable,
  deleteFrom,
  insert,
  UnmodeledBlockerError,
  update,
  type Fragment,
  type InsertNeedsValues,
  type Refs,
  type Row,
  type SqlClass,
} from "@smonn/db";
import { defineConfig, WatcherLockedError, type Config } from "@smonn/db/dev";
import { nodeMigrationSource } from "@smonn/db/node";
import { postgresJsDriver } from "@smonn/db/postgres-js";

export const used: unknown[] = [defineDatabase, defineConfig, nodeMigrationSource, postgresJsDriver, WatcherLockedError];
export type Used = [Fragment, Config, InsertNeedsValues<{ id: number }, { id: number }>, SqlClass];
export type MigrationError = ChainBrokenError | UnmodeledBlockerError;

// @ts-expect-error -- an unknown key is present even without exactOptionalPropertyTypes.
defineTable((c) => ({ a: c.integer(), b: c.integer() }), (t) => ({ primaryKey: [t.a, t.b], uniques: undefined }));
declare const extras: () => { name: string } | { name: string; uniques: undefined };
// @ts-expect-error -- one branch returns an unknown key.
defineTable((c) => ({ id: c.integer() }), extras);

const { products } = defineDatabase({
  public: {
    products: defineTable((c) => ({ name: c.text(), tags: c.text().array() })),
  },
}).public;
const fields = (p: Refs<Row<typeof products>, { name: "text"; tags: "text[]" }>) => ({
  matches: p.name.like("a%"),
  tagged: p.tags.includes("sale"),
});
insert(products).values({}).returning(fields);
update(products).set({ name: null }).allRows().returning(fields);
deleteFrom(products).allRows().returning(fields);
`;

const packed = usePackedPackage();
let dir: string;
let project: string;

/** The manifest consumers get: read from the tarball, not the repo's package.json. */
function packedManifest(): unknown {
  return JSON.parse(packed.packedManifest);
}

/** Export targets that are not built files in `dist/`; `package.json` itself is the one allowed. */
function outsideDist(): string[] {
  const targets = Object.values(packedExportMap());
  return targets.filter((target) => target !== "./package.json" && !target.startsWith("./dist/"));
}

function packedExportMap(): Record<string, string> {
  return stringRecord(field(packedManifest(), "exports"), "packed package.json exports");
}

/** Each export built from `dist/`, as its import specifier and the source tsdown builds it from. */
function entryPoints(): (readonly [string, string])[] {
  return Object.entries(packedExportMap())
    .filter(([, target]) => target.startsWith("./dist/"))
    .map(([subpath, target]) => {
      const source = entries[basename(target, ".mjs")];
      if (source === undefined) throw new Error(`${subpath} has no entry in tsdown.config.ts`);
      return [subpath === "." ? "@smonn/db" : `@smonn/db/${subpath.slice(2)}`, source] as const;
    });
}

/** What each installed `dist/` module outside `sideEffects` runs at import, by `./dist/` path. */
async function effectsOutsideSideEffects(): Promise<Record<string, string[]>> {
  const declared: unknown = field(packedManifest(), "sideEffects");
  const files = await readdir(join(project, "node_modules/@smonn/db/dist"));
  const pure = files
    .filter((file) => file.endsWith(".mjs"))
    .map((file) => `./dist/${file}`)
    .filter((file) => !(Array.isArray(declared) && declared.includes(file)));
  const effects = await Promise.all(
    pure.map(async (file) => {
      const source = await readFile(join(project, "node_modules/@smonn/db", file), "utf8");
      return [file, topLevelEffects(source)] as const;
    }),
  );
  return Object.fromEntries(effects);
}

/** The export names of the module at `specifier`, as Node imports it from `cwd`. */
function exportsOf(specifier: string, cwd: string): string {
  const print = "console.log(Object.keys(await import(process.argv[1])).join())";
  return run("node", ["--input-type=module", "--eval", print, specifier], cwd);
}

beforeAll(async () => {
  // The resolve hook reports real paths, and macOS links the temp folder elsewhere.
  dir = await realpath(await mkdtemp(join(tmpdir(), "smonn-db-package-")));
  project = join(dir, "project");
  await mkdir(join(project, "migrations"), { recursive: true });
  await writeFile(join(project, "package.json"), '{ "private": true, "type": "module" }\n');
  run("pnpm", packed.installArgs, project);
}, 240_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the packed package", () => {
  it("builds without changing the exports and bin in package.json", () => {
    // tsdown rewrites them from tsdown.config.ts, so a change means the committed copy is stale.
    expect(packed.builtPackageJson).toBe(packed.packageJson);
  });

  it("points every export at a built file in dist/", () => {
    expect(outsideDist()).toEqual([]);
  });

  it("declares only the bin and the Definition Worker as having side effects", () => {
    // Each runs at import: the bin runs main(), and the Worker loads a Definition and posts it.
    // Every other built module is declarations only.
    const bins = Object.values(stringRecord(field(packedManifest(), "bin"), "packed bin"));
    expect(field(packedManifest(), "sideEffects")).toEqual([
      ...bins,
      "./dist/definition-worker.mjs",
    ]);
  });

  it("runs no code at import in a built module outside sideEffects", async () => {
    const effects = await effectsOutsideSideEffects();
    expect(Object.keys(effects)).not.toHaveLength(0);
    expect(Object.entries(effects).filter(([, found]) => found.length > 0)).toEqual([]);
  });

  it("exports each entry point as its source does", () => {
    const points = entryPoints();
    const installed = points.map(([name]) => [name, exportsOf(name, project)]);
    const sources = points.map(([name, source]) => [
      name,
      exportsOf(pathToFileURL(join(repo, source)).href, repo),
    ]);
    expect(installed).not.toHaveLength(0);
    expect(installed).toEqual(sources);
  });

  it("types each entry point", async () => {
    await writeFile(join(project, "consumer.ts"), CONSUMER);
    await writeFile(
      join(project, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "nodenext",
          strict: true,
          noEmit: true,
          // postgres's types need @types/node, which the project doesn't install.
          typeRoots: [join(repo, "node_modules/@types")],
          types: ["node"],
        },
        files: ["consumer.ts"],
      }),
    );

    expect(() => run(join(repo, "node_modules/.bin/tsc"), [], project)).not.toThrow();
  });

  it("throws the package root's ChainBrokenError when rebase finds a broken base", () => {
    const check = `import { rejects } from "node:assert/strict";
import { ChainBrokenError, UnmodeledBlockerError } from "@smonn/db";
import { rebase } from "@smonn/db/dev";
import { nodeFileSystem } from "@smonn/db/node";

const broken = {
  filename: "000001-create.sql",
  content: "--! Previous: -\\n--! Hash: sha256:" + "0".repeat(64) + "\\n\\nselect 1;\\n",
};
await rejects(
  rebase({
    fileSystem: nodeFileSystem(),
    migrations: "./migrations",
    base: { list: async () => [broken] },
    onto: "main",
    unheld: [],
  }),
  (error) => error instanceof ChainBrokenError && !(error instanceof UnmodeledBlockerError),
);
`;
    expect(() => run("node", ["--input-type=module", "--eval", check], project)).not.toThrow();
  });

  // The built package's check runs deeper than the 10 frames Node keeps by default.
  it("names the file and line of a mistake that a deep check in the built package finds", async () => {
    const table = join(project, "deep.ts");
    await writeFile(
      table,
      `import { defineTable, sql } from "@smonn/db";

export const deep = defineTable(
  (c) => ({ id: c.uuid().primaryKey(), email: c.text() }),
  (t) => ({ indexes: [{ columns: [t.email], where: sql\`\${t.id} = \${"x"}\` }] }),
);
`,
    );
    await writeFile(
      join(project, "deep-db.ts"),
      `import { defineDatabase } from "@smonn/db";
import { deep } from "./deep.ts";

export default defineDatabase({ app: { deep } });
`,
    );

    await expect(loadDefinitionInWorker(join(project, "deep-db.ts"))).rejects.toThrow(
      `${relative(process.cwd(), table)}:3: The table's indexes takes column references`,
    );
  });

  it("runs the smonndb bin against a config that imports @smonn/db/dev", async () => {
    await writeFile(
      join(project, "smonndb.config.ts"),
      `import { defineConfig } from "@smonn/db/dev";

export default defineConfig({ definition: "./db.ts", migrations: "./migrations", url: undefined });
`,
    );

    expect(run(join(project, "node_modules/.bin/smonndb"), ["verify"], project)).toBe(
      "verified 0 migrations\n",
    );
  });
});
