import { describe, expect, it } from "vitest";
import { A, B, folder, MIGRATIONS, rebaseFolder, X } from "./rebase.test-helper.ts";

describe("rebase, when git ignores the folder", () => {
  it("refuses, writing nothing, on an empty path, which stands for the folder itself", async () => {
    const fileSystem = folder(A, B, X);
    const before = new Map(fileSystem.files);

    await expect(rebaseFolder(fileSystem, [A, B], [""])).rejects.toThrow(
      `${MIGRATIONS} is ignored by git, itself or a parent folder, so git can't hold its migrations or set them aside; stop ignoring it, then rerun rebase`,
    );
    expect(fileSystem.files).toStrictEqual(before);
  });
});
