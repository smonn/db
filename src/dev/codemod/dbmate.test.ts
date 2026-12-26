import { expect, it } from "vitest";
import { isDbmateMigration } from "./dbmate.ts";
import { dbmateEject, dbmateImport } from "./index.ts";

const filename = "000001-first.sql";
const validBody = "-- migrate:up\nselect 1;\n-- migrate:down\n";

it.each([
  ["-- migrate:up\nselect 1;", "missing migrate:down marker"],
  ["select 1;", "missing migrate:up and migrate:down markers"],
  ["-- migrate:down\n-- migrate:up\n", "expected a single-line migrate:up marker"],
  ["-- migrate:up\n-- migrate:up\n-- migrate:down\n", "expected a single-line migrate:down marker"],
  ["select 2;\n" + validBody, "SQL before the first marker"],
  ["-- a comment\nselect 2;\n" + validBody, "SQL before the first marker"],
  [validBody + "-- migrate:down typo:false\n", "expected a single-line migrate:up marker"],
  ["--\nmigrate:up\n-- migrate:down\n", "expected a single-line migrate:up marker"],
  ["-- migrate:up tx:false\n-- migrate:down\n", "unknown marker option tx:false"],
  ["-- migrate:up\n-- migrate:down tx:false\n", "unknown marker option tx:false"],
])("names the invalid source file for %j", (content, error) => {
  expect(() => dbmateImport.decode([{ filename, content }])).toThrow(`${filename}: ${error}`);
});

it("skips files with no version", () => {
  expect(dbmateImport.decode([{ filename: "readme.sql", content: "not a migration" }])).toEqual({
    steps: [],
    losses: [],
  });
});

it.each([
  "$$a\r\nb$$",
  "$body_2$'$$'\r\n$body_2$",
  "$π🙂$a\r\nb$π🙂$",
  "-- comment\r'a\r\nb'",
  "'it''s\r\nhere'",
  "'some'\r\n'\\', 'a\r\nb'",
  "E'it\\'s\r\nhere'",
  "e'a' -- comment\r\n'\\'\r\nb'",
  "E'' -- don't\n|| 'a\r\nb'",
  "E'a' -- don't\r\n  -- '\n'it\\'s'\r\n'\\'\r\nb'",
  "E'a'  '\\', 'a\r\nb'",
  '"a""b\r\nc"',
  "U&'a\r\nb'",
  'U&"a\r\nb"',
])("refuses CRLF in forward SQL quoted as %j", (value) => {
  const content = validBody + `-- migrate:up\nselect ${value};\n-- migrate:down\n`;
  expect(() => dbmateImport.decode([{ filename, content }])).toThrow(
    `${filename}: CRLF in quoted SQL would change forward replay`,
  );
});

it("normalizes formatting and ignores quotes in comments and discarded down SQL", () => {
  const content = [
    "-- migrate:up",
    "-- '",
    '/* /* */ "$$',
    "*/ select ab$tag$, 'a\nb', $$a\nb$$, E'a'",
    "'b';",
    "-- migrate:down",
    "select 'a",
    "b';",
  ].join("\r\n");
  expect(dbmateImport.decode([{ filename, content }])).toEqual({
    steps: [
      {
        filename,
        version: "000001",
        body: "\n-- '\n/* /* */ \"$$\n*/ select ab$tag$, 'a\nb', $$a\nb$$, E'a'\n'b';",
        noTransaction: false,
      },
    ],
    losses: [`${filename}: CRLF normalized to LF.`, `${filename}: down section 1 is discarded.`],
  });
});

it("ends a comment after an E string at CRLF even when it contains an apostrophe", () => {
  const content = "-- migrate:up\nselect E'' -- don't\r\n|| 'ab';\n-- migrate:down\n";
  const { steps, losses } = dbmateImport.decode([{ filename, content }]);
  expect(steps[0]?.body).toBe("\nselect E'' -- don't\n|| 'ab';");
  expect(losses).toEqual([`${filename}: CRLF normalized to LF.`]);
});

it("sorts filenames as strings and keeps a BOM inside forward SQL", () => {
  const result = dbmateImport.decode([
    { filename: "2.sql", content: validBody },
    {
      filename: "10.sql",
      content: "-- migrate:up  transaction:false \nselect '\uFEFF';\n-- migrate:down",
    },
  ]);
  expect(result.steps).toEqual([
    { filename: "10.sql", version: "10", body: "\nselect '\uFEFF';", noTransaction: true },
    { filename: "2.sql", version: "2", body: "\nselect 1;", noTransaction: false },
  ]);
  expect(result.losses).toEqual([]);
});

it.each([
  { filename: "000001.sql", migration: true },
  { filename: "000001-first.sql", migration: true },
  { filename: "prefix-000001.sql", migration: false },
  { filename: "000001.sql.bak", migration: false },
])("recognizes dbmate migration filenames: $filename", ({ filename: name, migration }) => {
  expect(isDbmateMigration(name)).toBe(migration);
});

it.each(["-- migrate:up\nselect 1;\n", "select 1;\n-- migrate:down"])(
  "refuses a marker at the boundary of a SQL body %j",
  (body) => {
    expect(() => dbmateEject.encode([{ filename, noTransaction: false, body }])).toThrow(
      `${filename}: body contains a dbmate migration marker`,
    );
  },
);

it.each([
  "--migrate:up",
  "--\fmigrate:up",
  "--\rmigrate:up",
  "--\tmigrate:up",
  "--\n migrate:up",
  "-- migrate:down\ftransaction:false",
  "-- migrate:up\rtransaction:false",
  "-- migrate:down\ttransaction:false",
  "-- migrate:up\ntransaction:false",
])("refuses dbmate marker %j in the body", (marker) => {
  const step = { filename, noTransaction: false, body: `select 1;\n${marker}\n` };
  expect(() => dbmateEject.encode([step])).toThrow(
    `${filename}: body contains a dbmate migration marker`,
  );
});

it.each([
  "  -- migrate:up",
  "-- migrate:upward",
  "-- migrate:downward",
  "--\u00A0migrate:up",
  "-- migrate:down\u00A0transaction:false",
  "-- comment\u2028-- migrate:up",
  "-- comment\r-- migrate:up",
])("keeps non-marker SQL comments %j", (comment) => {
  const body = `select 1;\n${comment}\n`;
  expect(dbmateEject.encode([{ filename, noTransaction: false, body }]).files).toEqual([
    { filename, version: "000001", content: `-- migrate:up\n${body}\n-- migrate:down\n` },
  ]);
});

it("refuses a filename dbmate would skip", () => {
  const step = { filename: "000001-line\nbreak.sql", noTransaction: false, body: "select 1;\n" };
  expect(() => dbmateEject.encode([step])).toThrow(
    `${step.filename}: dbmate would skip this filename`,
  );
});
