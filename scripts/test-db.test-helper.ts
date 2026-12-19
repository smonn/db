import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { type Mock, vi } from "vitest";

export type Result = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
};
export type Spawn = (
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => Result;

// What `test-db.ts` runs: `docker`.
export const docker: Mock<Spawn> = vi.fn<Spawn>();

export function routeSpawn<T extends { spawnSync: unknown }>(actual: T): T {
  return { ...actual, spawnSync: docker };
}

export function ok(stdout = ""): Result {
  return { status: 0, stdout, stderr: "" };
}

export function fail(stderr: string): Result {
  return { status: 1, stdout: "", stderr };
}

// What `spawnSync` returns when its `timeout` kills the child: no status, the output so far.
export function timedOut(stdout = "", stderr = ""): Result {
  return {
    status: null,
    stdout,
    stderr,
    error: Object.assign(new Error("spawnSync docker ETIMEDOUT"), { code: "ETIMEDOUT" }),
  };
}

// `docker compose ls --all --format json` lists each project's config files, comma-separated.
export function listing(...projects: { name: string; files: string[] }[]): Result {
  return ok(
    JSON.stringify(
      projects.map(({ name, files }) => ({
        Name: name,
        Status: "running(1)",
        ConfigFiles: files.join(","),
      })),
    ),
  );
}
