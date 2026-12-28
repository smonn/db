import type { registerHooks, RegisterHooksOptions } from "node:module";
import { relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readDefinition } from "../catalog/index.ts";
import type { LoadedDefinition } from "./definition-loader.ts";
import { definitionOf } from "./definition-file.ts";

/** What a load needs from the thread it runs in: Node's resolve hooks, and an `import()` they see. */
export type ModuleLoader = {
  readonly registerHooks: typeof registerHooks;
  readonly importDefault: (file: string) => Promise<unknown>;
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
  // PROTOTYPE for #1007: at the default 10 frames, a deep check pushes the user's own frame out.
  Error.stackTraceLimit = 50;
  try {
    return await loader.importDefault(file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failing = failingModule(error, graph) ?? file;
    throw new Error(`${relative(process.cwd(), failing)}${lineIn(error, failing)}: ${message}`, {
      cause: error,
    });
  }
}

/**
 * The module of the graph that `error`'s stack names first: a throw's top frame, as a file URL, or
 * a syntax error's first line, as a path.
 */
export function failingModule(error: unknown, graph: ReadonlySet<string>): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== "string") return undefined;
  const { stack } = error;
  const named = [...graph]
    .map((file) => ({ file, at: firstMention(stack, file) }))
    .filter(({ at }) => at !== -1)
    .toSorted((a, b) => a.at - b.at);
  return named[0]?.file;
}

/** The `:line` that `error`'s stack gives `file`, or nothing. PROTOTYPE for #1007. */
function lineIn(error: unknown, file: string): string {
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  const at = firstMention(stack, file);
  return at === -1 ? "" : (/:\d+/u.exec(stack.slice(at + "file://".length))?.[0] ?? "");
}

/** Where `stack` first names `file`, as a URL or a path followed by its line, or -1. */
function firstMention(stack: string, file: string): number {
  const found = [`${pathToFileURL(file).href}:`, `${file}:`]
    .map((needle) => stack.indexOf(needle))
    .filter((at) => at !== -1);
  return found.length === 0 ? -1 : Math.min(...found);
}
