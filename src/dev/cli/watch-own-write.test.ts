import { describe, expect, it } from "vitest";
import type { FileSystem } from "../../runtime/ports/index.ts";
import { isOwnWrite } from "./watch.ts";

const migrations = "/project/migrations";
const current = `${migrations}/current.sql`;
const fileSystem: Pick<FileSystem, "readFile"> = {
  readFile: () => Promise.resolve("select 1;\n"),
};

describe("isOwnWrite", () => {
  it("skips a burst of watch's own write and the migrations folder path", async () => {
    expect(await isOwnWrite(fileSystem, current, "select 1;\n", [current, migrations])).toBe(true);
  });

  it("skips a burst of only its own write", async () => {
    expect(await isOwnWrite(fileSystem, current, "select 1;\n", [current])).toBe(true);
  });

  it("runs when the burst names another file, or the content changed", async () => {
    const other = `${migrations}/0001.sql`;
    expect(await isOwnWrite(fileSystem, current, "select 1;\n", [current, other])).toBe(false);
    expect(await isOwnWrite(fileSystem, current, "select 2;\n", [current, migrations])).toBe(false);
  });

  it("runs on the folder path alone", async () => {
    expect(await isOwnWrite(fileSystem, current, "select 1;\n", [migrations])).toBe(false);
  });
});
