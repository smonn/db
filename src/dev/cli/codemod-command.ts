import { isUtf8 } from "node:buffer";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import nodePath, { basename, dirname, join, resolve } from "node:path";
import { nodeFileSystem, nodeMigrationSource } from "../../adapters/node/index.ts";
import { CURRENT_FILENAME } from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import {
  dbmateEject,
  dbmateImport,
  ejectDbmate,
  importDbmate,
  isDbmateMigration,
} from "../codemod/index.ts";
import { UsageError, type EjectDocument, type ImportDocument } from "../output/index.ts";
import type { Project } from "./project.ts";

export type CodemodCommand = ({ readonly name: "eject" } | { readonly name: "import" }) & {
  readonly config: string;
  readonly dbmateDir: string;
  readonly dryRun: boolean;
};

export function parseCodemod(
  name: CodemodCommand["name"],
  args: readonly string[],
  config: string,
  flags: { readonly "dbmate-dir"?: string; readonly "dry-run"?: boolean },
): CodemodCommand {
  const { "dbmate-dir": dbmateDir, "dry-run": dryRun } = flags;
  const [tool] = args;
  if (args.length !== 1) {
    throw new UsageError(`${name} takes one argument, the tool`);
  }
  if (tool !== "dbmate") throw new UsageError(`unknown ${name} tool ${tool}`);
  if (dbmateDir === undefined || dbmateDir === "")
    throw new UsageError(`${name} requires --dbmate-dir`);
  return { name, config, dbmateDir, dryRun: dryRun === true };
}

export async function runCodemod(
  driver: Driver,
  command: CodemodCommand,
  project: Project,
): Promise<EjectDocument | ImportDocument> {
  const searchPath = new URL(project.url).searchParams.get("search_path") ?? "";
  const options = {
    driver,
    containsDirectory,
    trackingSchema: project.trackingSchema,
    dbmateUrlSchema: searchPath.split(",", 1)[0]!.trim(),
  };
  const dbmateDir = resolve(command.dbmateDir);
  if (command.name === "import") {
    const source = await realpath(dbmateDir);
    const destination = await resolveDestination(project.migrationsFolder);
    const plan = await importDbmate(dbmateImport, {
      ...options,
      publish: command.dryRun ? undefined : publisher(destination),
      source: { directory: source, list: () => readDbmateFiles(source) },
      destination: { ...destinationFolder(destination), hasCurrent: () => hasCurrent(destination) },
    });
    return { command: "import", ok: true, plan };
  }

  const source = await realpath(project.migrationsFolder);
  const destination = await resolveDestination(dbmateDir);
  const plan = await ejectDbmate(dbmateEject, {
    ...options,
    publish: command.dryRun ? undefined : publisher(destination),
    source: {
      directory: source,
      migrations: nodeMigrationSource(source),
      hasCurrent: () => hasCurrent(source),
    },
    destination: destinationFolder(destination),
  });
  return { command: "eject", ok: true, plan };
}

function publisher(destination: string) {
  const fs = nodeFileSystem();
  return {
    mkdir: () => fs.mkdir(destination),
    file: (name: string, content: string) => fs.publishFile(join(destination, name), content),
  };
}

async function hasCurrent(directory: string): Promise<boolean> {
  return (await existingPath(join(directory, CURRENT_FILENAME))) !== null;
}

function destinationFolder(directory: string) {
  return {
    directory,
    list: () => listDestination(directory),
    matches: async ({ filename, content }: { filename: string; content: string }) =>
      (await readFile(join(directory, filename))).equals(Buffer.from(content)),
  };
}

async function readDbmateFiles(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.filter((entry) => !entry.isDirectory() && isDbmateMigration(entry.name));
  return Promise.all(
    files.map(async ({ name: filename }) => {
      const bytes = await readFile(join(directory, filename));
      if (!isUtf8(bytes)) throw new Error(`${filename}: invalid UTF-8`);
      return { filename, content: bytes.toString("utf8") };
    }),
  );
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
