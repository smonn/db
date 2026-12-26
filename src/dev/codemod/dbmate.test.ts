import { expect, it } from "vitest";
import { isDbmateMigration } from "./dbmate.ts";
import { dbmateEject } from "./index.ts";

const filename = "000001-first.sql";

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
