import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changedPaths, takeSnapshot, withModules, type WatchSnapshot } from "./watch-snapshot.ts";

let root: string;
let users: string;
let migrations: string;
let first: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "smonn-db-snapshot-"));
  users = join(root, "users.ts");
  migrations = join(root, "migrations");
  first = join(migrations, "000001-users.sql");
  mkdirSync(migrations);
  writeFileSync(users, "a");
  writeFileSync(first, "select 1;\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const take = (): WatchSnapshot => takeSnapshot([users], migrations);

/** The paths that `change` changes. */
function changedBy(change: () => void): string[] {
  const before = take();
  change();
  return changedPaths(before, take(), migrations);
}

describe("changedPaths", () => {
  it("names nothing when nothing changed", () => {
    expect(changedBy(() => {})).toStrictEqual([]);
  });

  it("names a module and a migration with new content, modules first", () => {
    const changed = changedBy(() => {
      writeFileSync(first, "select 2;\n");
      writeFileSync(users, "b");
    });

    expect(changed).toStrictEqual([users, first]);
  });

  it("names a file saved again with the content it had", () => {
    const { ctimeNs } = statSync(users, { bigint: true });

    const changed = changedBy(() => {
      // A coarse clock can give two quick saves one time.
      while (statSync(users, { bigint: true }).ctimeNs === ctimeNs) writeFileSync(users, "a");
    });

    expect(changed).toStrictEqual([users]);
  });

  it("names a file whose save put its old modification time back", () => {
    const { atime, mtime } = statSync(users);

    const changed = changedBy(() => {
      writeFileSync(users, "b");
      utimesSync(users, atime, mtime);
    });

    expect(changed).toStrictEqual([users]);
  });

  it("names a deleted module, and a migration that appears or goes", () => {
    const second = join(migrations, "000002-posts.sql");

    const changed = changedBy(() => {
      rmSync(users);
      rmSync(first);
      writeFileSync(second, "select 2;\n");
    });

    expect(changed).toStrictEqual([users, first, second]);
  });

  it("names a migrations folder that another one replaced", () => {
    rmSync(first);

    const changed = changedBy(() => {
      const next = join(root, "next");
      mkdirSync(next);
      rmSync(migrations, { recursive: true });
      renameSync(next, migrations);
    });

    expect(changed).toStrictEqual([migrations]);
  });

  it("names a deleted migrations folder and what it held", () => {
    const changed = changedBy(() => {
      rmSync(migrations, { recursive: true });
    });

    expect(changed).toStrictEqual([migrations, first]);
  });

  it("names only what a new migrations folder holds", () => {
    rmSync(migrations, { recursive: true });

    const changed = changedBy(() => {
      mkdirSync(migrations);
      writeFileSync(first, "select 1;\n");
    });

    expect(changed).toStrictEqual([first]);
  });

  it("ignores a change inside a subfolder of the migrations folder", () => {
    const old = join(migrations, "old");
    mkdirSync(old);

    const changed = changedBy(() => {
      writeFileSync(join(old, "notes.md"), "notes\n");
    });

    expect(changed).toStrictEqual([]);
  });
});

/** The paths changed since `snapshot`, once a load named `files` as the module graph. */
function changedSince(snapshot: WatchSnapshot, files: readonly string[]): string[] {
  return changedPaths(withModules(snapshot, files), takeSnapshot(files, migrations), migrations);
}

describe("withModules", () => {
  it("keeps the state a known module had before the load", () => {
    const before = take();
    writeFileSync(users, "b");

    expect(changedSince(before, [users])).toStrictEqual([users]);
  });

  it("counts a new module as changed only when it was written since the snapshot", () => {
    const posts = join(root, "posts.ts");
    const tags = join(root, "tags.ts");
    writeFileSync(posts, "a");
    writeFileSync(tags, "a");
    const before = { ...take(), takenAt: statSync(tags).ctimeMs + 1 };
    while (statSync(tags).ctimeMs < before.takenAt) writeFileSync(tags, "b");

    expect(changedSince(before, [users, posts, tags])).toStrictEqual([tags]);
  });

  it("counts a new module written at the snapshot's very time as changed", () => {
    const posts = join(root, "posts.ts");
    writeFileSync(posts, "a");
    const before = { ...take(), takenAt: statSync(posts).ctimeMs };

    expect(changedSince(before, [users, posts])).toStrictEqual([posts]);
  });

  it("counts a missing module as changed only once it appears", () => {
    const gone = join(root, "gone.ts");
    const before = take();
    expect(changedSince(before, [users, gone])).toStrictEqual([]);

    const known = withModules(before, [users, gone]);
    writeFileSync(gone, "a");

    expect(changedPaths(known, takeSnapshot([users, gone], migrations), migrations)).toStrictEqual([
      gone,
    ]);
  });

  it("forgets a module the load no longer reached", () => {
    const before = take();
    rmSync(users);

    expect(changedSince(before, [])).toStrictEqual([]);
  });
});
