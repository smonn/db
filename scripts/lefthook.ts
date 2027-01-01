/**
 * Prints the Lefthook binary installed in this checkout, or nothing when it has none.
 * `.lefthookrc` assigns the output to `LEFTHOOK_BIN`, so the hooks every worktree shares don't run
 * the binary of whichever worktree ran `lefthook install` last (#1090).
 */
import { createRequire } from "node:module";
import { join } from "node:path";

// get-exe.js is Lefthook's own CommonJS lookup of the platform binary; it ships no types.
const load: (path: string) => { getExePath: () => string } = createRequire(import.meta.url);

export function localLefthook(root: string): string | undefined {
  try {
    return load(join(root, "node_modules/lefthook/get-exe.js")).getExePath();
  } catch {
    // No Lefthook, or none for this platform: the hook goes on to its own search.
  }
  return undefined;
}

export function main(root: string = join(import.meta.dirname, "..")): void {
  const binary = localLefthook(root);
  if (binary !== undefined) console.log(binary);
}

if (import.meta.main) main();
