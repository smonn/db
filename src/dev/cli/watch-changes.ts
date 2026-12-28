import { join } from "node:path";
import { CURRENT_FILENAME, writeCurrent } from "../../runtime/internal/index.ts";
import type { FileSystem } from "../../runtime/ports/index.ts";
import type { GeneratedFiles } from "../generate/index.ts";
import { afterRun, changedPaths, takeSnapshot, type WatchSnapshot } from "./watch-snapshot.ts";

export type WatchChanges = {
  /**
   * Looks at `files` and the migrations folder. Returns `"changing"` when they differ from the last
   * look, since late or lost events can't tell when a save of many files is over. Otherwise returns
   * the paths that changed since the last run began, apart from watch's own write, or
   * `"unchanged"`. The first look returns no paths, for the run at start.
   */
  look(files: Iterable<string>): Promise<"changing" | "unchanged" | readonly string[]>;
  /**
   * Records the run the last look started, whose load reached `files`. `generated` is what it left
   * in `current.sql`, or undefined when it failed before that is known.
   */
  ran(files: Iterable<string>, generated: GeneratedFiles | undefined): Promise<void>;
};

/** `current.sql`'s content is unknown, so any change to it starts a run. */
const UNKNOWN: unique symbol = Symbol("unknown");

/** Tells which of the files watch depends on changed since its last run. */
export function watchChanges(
  fileSystem: Pick<FileSystem, "readFile">,
  migrations: string,
): WatchChanges {
  const currentPath = join(migrations, CURRENT_FILENAME);
  let looked = takeSnapshot(new Set(), migrations);
  /** The files as the last run found them, before it read any, plus watch's own write. */
  let seen: WatchSnapshot | undefined;
  /** What `current.sql` held before the last run, and what that run left in it. */
  let before: string | undefined;
  let written: string | undefined | typeof UNKNOWN = UNKNOWN;
  return {
    async look(files) {
      const last = looked;
      looked = takeSnapshot(files, migrations);
      if (seen === undefined) {
        before = await fileSystem.readFile(currentPath);
        return [];
      }
      if (changedPaths(last, looked, migrations).length > 0) return "changing";
      const changed = changedPaths(seen, looked, migrations);
      if (changed.length === 0) return "unchanged";
      before = await fileSystem.readFile(currentPath);
      const changes = changed.filter((path) => path !== currentPath || before !== written);
      if (changes.length > 0) return changes;
      seen = looked;
      return "unchanged";
    },
    async ran(files, generated) {
      seen = afterRun(looked, files, migrations);
      written = generated === undefined ? UNKNOWN : await contentAfter(generated, before);
    },
  };
}

/** What `current.sql` holds after a run: what generate wrote, or what it left there. */
async function contentAfter(
  result: GeneratedFiles,
  before: string | undefined,
): Promise<string | undefined> {
  if (result.file === "written") return (await writeCurrent(result.sql!)).content;
  return result.file === "removed" ? undefined : before;
}
