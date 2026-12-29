import type { registerHooks, RegisterHooksOptions } from "node:module";
import { relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readDefinition } from "../catalog/index.ts";
import type { LoadedDefinition } from "./definition-loader.ts";
import { definitionOf } from "./definition-file.ts";

/** What a load needs from the thread it runs in: Node's resolve hooks, and an `import()` they see. */
export type ModuleLoader = {
  readonly registerHooks: typeof registerHooks;
  readonly importDefault: (file: string) => Promise<unknown>;
  /** Emits `unhandledRejection` for a promise the Definition never awaited. */
  readonly process: {
    on(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
  };
};

/**
 * Loads the Definition file at `file` in this thread, noting every file its module graph resolves.
 * A failed load rejects with an error whose `files` holds the graph resolved so far.
 */
export async function loadDefinition(
  file: string,
  loader: ModuleLoader,
): Promise<LoadedDefinition> {
  const files = new Set<string>();
  // Registered after the caller's own imports, so it sees only the Definition's module graph.
  const hooks = loader.registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = resolveNoting(specifier, context, nextResolve, files);
      if (resolved.url.startsWith("file:") && !resolved.url.includes("/node_modules/")) {
        files.add(fileURLToPath(resolved.url));
      }
      return resolved;
    },
  });
  try {
    const definition = definitionOf(file, await importNamingModule(file, files, loader));
    return { ...readDefinition(definition), files: [...files] };
  } catch (error) {
    // Watch keeps watching a new import that broke, so a fix to it starts the next run.
    throw error instanceof Error ? Object.assign(error, { files: [...files] }) : error;
  } finally {
    hooks.deregister();
  }
}

type ResolveArgs = Parameters<NonNullable<RegisterHooksOptions["resolve"]>>;

/**
 * Resolves `specifier`, and when a relative one fails, adds the file it names to `files`, so watch
 * watches where a new import will appear.
 */
export function resolveNoting(
  specifier: ResolveArgs[0],
  context: ResolveArgs[1],
  nextResolve: ResolveArgs[2],
  files: Set<string>,
): ReturnType<ResolveArgs[2]> {
  try {
    return nextResolve(specifier, context);
  } catch (error) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") === true) {
      files.add(fileURLToPath(new URL(specifier, context.parentURL)));
    }
    throw error;
  }
}

async function importNamingModule(
  file: string,
  graph: ReadonlySet<string>,
  loader: ModuleLoader,
): Promise<unknown> {
  // A check deep in this package would push the Definition's frame past the 10 that Node keeps.
  Error.stackTraceLimit = Infinity;
  const rejected = new Promise<never>((_resolve, reject) => {
    // Not `once`: a second rejection in the same tick would then end the Worker before the load fails.
    loader.process.on("unhandledRejection", reject);
  });
  try {
    const value = await Promise.race([loader.importDefault(file), rejected]);
    // Node reports an unhandled rejection only once the microtasks drain, so give it a turn.
    await Promise.race([setImmediate(), rejected]);
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failing = failingModule(error, graph) ?? { file, line: "" };
    const where = `${relative(process.cwd(), failing.file)}${failing.line}`;
    throw new Error(`${where}: ${message}`, { cause: error });
  }
}

/** Where a stack names a module, and the `:line` it gives there. */
type Mention = { readonly file: string; readonly at: number; readonly line: string };

/**
 * The module of the graph that `error`'s stack names first, and the line: a throw's top frame, as a
 * file URL, or a syntax error's first line, as a path.
 */
export function failingModule(
  error: unknown,
  graph: ReadonlySet<string>,
): { readonly file: string; readonly line: string } | undefined {
  if (!(error instanceof Error) || typeof error.stack !== "string") return undefined;
  const { stack } = error;
  const [named] = [...graph]
    .flatMap((file) => mentions(stack, file))
    .toSorted((a, b) => a.at - b.at);
  return named && { file: named.file, line: named.line };
}

/** Where `stack` first names `file` with a line, as a URL and as a path. */
function mentions(stack: string, file: string): Mention[] {
  return [`${pathToFileURL(file).href}:`, `${file}:`].flatMap((needle) => {
    // The message can name the file without a line before a frame names it with one.
    for (let at = stack.indexOf(needle); at !== -1; at = stack.indexOf(needle, at + 1)) {
      // From the needle's colon on.
      const line = /^:\d+/u.exec(stack.slice(at + needle.length - 1))?.[0];
      if (line !== undefined) return [{ file, at, line }];
    }
    return [];
  });
}
