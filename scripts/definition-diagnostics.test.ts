import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vitest";

vi.mock("node:child_process", (importOriginal) => importOriginal());

function diagnostics(source: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "definition-types-"));
  try {
    const config = join(dir, "tsconfig.json");
    const entry = resolve("src/runtime/index.ts");
    writeFileSync(
      join(dir, "probe.mts"),
      [
        `import { defineDomain, defineTable, sql, type ColumnFactories } from ${JSON.stringify(entry)};`,
        ...source,
      ].join("\n"),
    );
    writeFileSync(
      config,
      JSON.stringify({
        extends: resolve("tsconfig.no-node.json"),
        files: ["probe.mts"],
        include: [],
        compilerOptions: { noUnusedLocals: false },
      }),
    );
    const result = spawnSync("pnpm", ["exec", "tsc", "-p", config, "--pretty", "false"], {
      encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    expect({ status: result.status, output: result.stdout + result.stderr }).toMatchObject({
      status: 2,
    });
    return result.stdout.split(/^.*probe\.mts\(\d+,\d+\): /gmu).slice(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function firstLines(source: string[]): (string | undefined)[] {
  return diagnostics(source).map((message) => message.split("\n")[0]);
}

test("the first diagnostic says where to declare a composite primary key", () => {
  const messages = firstLines([
    "defineTable((c) => ({ a: c.integer().primaryKey(), b: c.integer().primaryKey() }));",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("Declare a composite primary key in defineTable's second callback"),
  ]);
});

test("the first diagnostic says to declare the primary key in one place", () => {
  const messages = firstLines([
    "declare const flag: boolean;",
    "declare const nameOnly: () => { name: string; primaryKey?: never };",
    "defineTable((c) => ({ a: c.integer().primaryKey() }), nameOnly);",
    "defineTable((c) => ({ a: c.integer().primaryKey() }), flag ? nameOnly : undefined);",
    "const optional = defineTable((c) => ({ a: c.integer().primaryKey(), b: c.integer() }), flag ? (r) => ({ unique: [{ columns: [r.a, r.b] }] }) : undefined);",
    'const guaranteed: readonly ["a", false] = optional["~keys"];',
    "defineTable((c) => ({ a: c.integer().primaryKey(), b: c.integer() }), (r) => ({ primaryKey: [r.a, r.b] }));",
    "defineTable((c) => ({ a: c.integer().primaryKey(), b: c.integer() }), flag ? (r) => ({ primaryKey: [r.a, r.b] }) : undefined);",
    "const key = <A, B>(r: { a: A; b: B }) => ({ primaryKey: [r.a, r.b] as const });",
    "const cols = (c: ColumnFactories) => ({ a: c.integer().primaryKey(), b: c.integer() });",
    "defineTable(cols, ...(flag ? [key] as const : [] as const));",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("Remove primaryKey() from the column or remove the table's primaryKey"),
    expect.stringContaining("Remove primaryKey() from the column or remove the table's primaryKey"),
    expect.stringContaining("Remove primaryKey() from the column or remove the table's primaryKey"),
  ]);
});

test("the first diagnostic names unsupported keys in inferred constraint entries", () => {
  const messages = firstLines([
    "declare const noWhere: { where?: never };",
    "defineTable((c) => ({ a: c.integer(), b: c.integer() }), (r) => ({ primaryKey: { ...noWhere, name: 'pk', columns: [r.a, r.b] }, unique: [{ ...noWhere, columns: [r.a, r.b] }] }));",
    "defineTable((c) => ({ a: c.integer(), b: c.integer() }), (r) => ({ primaryKey: { name: 'pk', columns: [r.a, r.b], where: 'true' } }));",
    "defineTable((c) => ({ a: c.integer(), b: c.integer() }), (r) => ({ unique: [{ columns: [r.a, r.b] }, { columns: [r.b, r.a], where: 'true' }] }));",
    "defineTable((c) => ({ a: c.integer(), b: c.integer() }), (r) => ({ primaryKey: { name: 'pk', columns: [r.a, r.b], where: 'true', method: 'btree' }, unique: [{ columns: [r.a, r.b], where: 'true' }] }));",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("Remove 'where' from the table's primaryKey entry"),
    expect.stringContaining("Remove 'where' from the table's unique entry"),
    expect.stringContaining("Remove the extra keys from the table's primaryKey entry"),
  ]);
});

test("array columns have no unique or references method", () => {
  const messages = firstLines([
    "const target = defineTable((c) => ({ id: c.integer().array().primaryKey() }));",
    "const jsonTarget = defineTable((c) => ({ id: c.jsonb<string[]>().unique() }));",
    "defineTable((c) => ({ a: c.jsonb<string[]>().references(() => jsonTarget.columns.id) }));",
    "defineTable((c) => ({ a: c.integer().array().notNull().unique() }));",
    "defineTable((c) => ({ a: c.integer().array().default(\"'{}'\").references(() => target.columns.id) }));",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("error TS2339: Property 'unique' does not exist"),
    expect.stringContaining("error TS2339: Property 'references' does not exist"),
  ]);
});

test("TypeScript names unavailable column modifiers and unknown references", () => {
  const messages = firstLines([
    "defineTable((c) => ({ a: c.text().identity() }));",
    "defineTable((c) => ({ a: c.integer().identity().default('1') }));",
    "defineTable((c) => ({ a: c.text().notNull().array() }));",
    "defineTable((c) => ({ a: c.integer().primaryKey().primaryKey() }));",
    "defineTable((c) => ({ a: c.integer(), b: c.integer() }), (r) => ({ primaryKey: [r.a, r.nope] }));",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("error TS2339: Property 'identity' does not exist"),
    expect.stringContaining("error TS2339: Property 'default' does not exist"),
    expect.stringContaining("error TS2339: Property 'array' does not exist"),
    expect.stringContaining("error TS2339: Property 'primaryKey' does not exist"),
    expect.stringContaining("error TS2339: Property 'nope' does not exist"),
  ]);
});

test("TypeScript gives structural errors for invalid callback return shapes", () => {
  const messages = diagnostics([
    "const cols = (c: ColumnFactories) => ({ a: c.integer(), b: c.integer() });",
    "defineTable(cols, () => ({ uniques: [] }));",
    "defineTable(cols, (r) => ({ primaryKey: [r.a] }));",
    "defineTable(cols, (r) => ({ unique: [{ columns: [r.a, r.b], nullsNotDistinct: 'yes' }] }));",
    "defineTable(cols, (r) => ({ indexes: [{ columns: [sql`1`, r.a] }] }));",
    "defineTable(cols, (r) => ({ foreignKeys: [{ columns: [r.a, r.b], references: [r.a] }] }));",
    "const target = defineTable((c) => ({ id: c.integer().primaryKey(), name: c.text() }));",
    "defineTable((c) => ({ a: c.text().references(() => target.columns.id) }));",
    "defineTable((c) => ({ a: c.text().references(() => target.columns.name) }));",
    "defineDomain((c) => c.integer().array());",
    "defineDomain((c) => c.integer().notNull());",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("Types of property 'uniques' are incompatible."),
    expect.stringContaining("Source has 1 element(s) but target requires 2."),
    expect.stringContaining("Types of property 'nullsNotDistinct' are incompatible."),
    expect.stringContaining("Property 'name' is missing in type"),
    expect.stringContaining("Types of property 'references' are incompatible."),
    expect.stringContaining("The types of '[\"~types\"].value' are incompatible"),
    expect.stringContaining("The types of '[\"~types\"].key' are incompatible"),
    expect.stringContaining("The types of '[\"~types\"].sqlClass' are incompatible"),
    expect.stringContaining("The types of '[\"~types\"].notNull' are incompatible"),
  ]);
});

test("the first diagnostic points to the invalid return value on a generated table", () => {
  const messages = firstLines([
    "defineTable((c) => ({ a: c.integer().generatedAs() }), () => ({}));",
    "defineTable((c) => ({ a: c.integer().generatedAs() }), () => ({ generated: {} }));",
    "defineTable((c) => ({ a: c.integer().generatedAs() }), () => ({ generated: { a: 1 } }));",
    "defineTable((c) => ({ a: c.integer().generatedAs() }), () => ({ generated: { a: sql`0`, z: sql`1` } }));",
    "defineTable((c) => ({ a: c.integer().primaryKey(), g: c.integer().generatedAs() }), (r) => ({ generated: { g: sql`1` }, unique: [{ columns: [r.a] }] }));",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("Type '{}' is not assignable to type 'Checked<"),
    expect.stringContaining("Property 'a' is missing in type '{}' but required"),
    expect.stringContaining("Type 'number' is not assignable to type 'SqlExpression'"),
    expect.stringContaining("z is no column that calls generatedAs()"),
    expect.stringContaining("is not assignable to type 'KeyRefs<"),
  ]);
});

test("the first diagnostic identifies a missing or conditional generated callback", () => {
  const messages = firstLines([
    "declare const flag: boolean;",
    "const expressions = () => ({ generated: { a: sql`1` } });",
    "defineTable((c) => ({ a: c.integer().generatedAs() }), ...(flag ? [expressions] as const : [() => ({ generated: { a: sql`2` } })] as const));",
    "defineTable((c) => ({ a: c.integer().generatedAs() }));",
    "defineTable((c) => ({ a: c.integer().generatedAs() }), flag ? expressions : undefined);",
    "defineTable((c) => ({ a: c.integer().generatedAs() }), ...(flag ? [expressions] as const : [] as const));",
    "const cols = (c: ColumnFactories) => ({ a: c.integer(), g: c.integer().generatedAs() });",
    "defineTable(cols, flag ? (r) => ({ generated: { g: sql`${r.a}` } }) : undefined);",
  ]);
  expect(messages).toEqual([
    expect.stringContaining("Add the generated expressions in defineTable's second callback"),
    expect.stringContaining("Add the generated expressions in defineTable's second callback"),
    expect.stringContaining("Add the generated expressions in defineTable's second callback"),
    expect.stringContaining("| undefined' is not assignable to parameter of type"),
  ]);
});
