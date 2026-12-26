import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import nodePath, { basename, dirname, join, resolve } from "node:path";
import { nodeFileSystem, nodeMigrationSource } from "../../adapters/node/index.ts";
import { CURRENT_FILENAME } from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import { dbmateEject, ejectDbmate, type EjectAdapter } from "../codemod/index.ts";
import { UsageError, type EjectDocument } from "../output/index.ts";
import type { Project } from "./project.ts";

const EJECT_ADAPTERS: { readonly dbmate: EjectAdapter } = { dbmate: dbmateEject };

export type EjectCommand = {
  readonly name: "eject";
  readonly config: string;
  readonly tool: keyof typeof EJECT_ADAPTERS;
  readonly dbmateDir: string;
  readonly dryRun: boolean;
};

export function parseEject(
  args: readonly string[],
  config: string,
  dbmateDir: string | undefined,
  dryRun: boolean | undefined,
): EjectCommand {
  const [tool] = args;
  if (args.length !== 1) {
    throw new UsageError("eject takes one argument, the tool");
  }
  if (tool !== "dbmate") throw new UsageError(`unknown eject tool ${tool}`);
  if (dbmateDir === undefined || dbmateDir === "")
    throw new UsageError("eject requires --dbmate-dir");
  return { name: "eject", config, tool, dbmateDir, dryRun: dryRun === true };
}

export async function runEject(
  driver: Driver,
  command: EjectCommand,
  project: Project,
): Promise<EjectDocument> {
  const source = await realpath(project.migrationsFolder);
  const destination = await resolveDestination(resolve(command.dbmateDir));
  const searchPath = new URL(project.url).searchParams.get("search_path") ?? "";
  const fs = nodeFileSystem();
  const plan = await ejectDbmate(EJECT_ADAPTERS[command.tool], {
    driver,
    containsDirectory,
    trackingSchema: project.trackingSchema,
    dbmateUrlSchema: searchPath.split(",", 1)[0]!.trim(),
    publish: command.dryRun
      ? undefined
      : {
          mkdir: () => fs.mkdir(destination),
          file: (name, content) => fs.publishFile(join(destination, name), content),
        },
    source: {
      directory: source,
      migrations: nodeMigrationSource(source),
      hasCurrent: async () => (await existingPath(join(source, CURRENT_FILENAME))) !== null,
    },
    destination: {
      directory: destination,
      list: () => listDestination(destination),
      matches: async ({ filename, content }) =>
        (await readFile(join(destination, filename))).equals(Buffer.from(content)),
    },
  });
  return { command: "eject", ok: true, plan };
}

export function containsDirectory(
  parent: string,
  directory: string,
  paths: typeof nodePath = nodePath,
): boolean {
  const relative = paths.relative(parent, directory);
  return !paths.isAbsolute(relative) && relative.split(paths.sep)[0] !== "..";
}

async function listDestination(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  return entries.map((entry) => ({
    name: entry.name,
    kind: entry.isFile()
      ? ("file" as const)
      : entry.isDirectory()
        ? ("directory" as const)
        : ("other" as const),
  }));
}

async function resolveDestination(path: string): Promise<string> {
  if ((await existingPath(path)) !== null) return realpath(path);
  return join(await resolveDestination(dirname(path)), basename(path));
}

function existingPath(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, "code") === "ENOENT";
}
