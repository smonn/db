/**
 * Starts this worktree's own test Postgres and writes its URL to `.env.test`, which
 * vitest.config.ts reads when `DATABASE_URL` is unset. The compose project is named after the
 * worktree's directory, and Docker picks the host port, so parallel worktrees never collide.
 * Rerunning it reuses a running server. Starting also removes the test servers whose worktree
 * directory is gone (see `orphanedProjects`); a worktree that only lost or moved its compose file
 * keeps its server.
 *
 * Run it with `node scripts/test-db.ts`, and `node scripts/test-db.ts stop` to remove the server.
 */
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { orphanedProjects, projectPrefix } from "./compose-orphans.ts";

export function projectName(root: string): string {
  return `${projectPrefix}${basename(root)
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]/gu, "-")}`;
}

export function parsePort(address: string): number | undefined {
  const lines = address.split("\n");
  // Stryker disable next-line StringLiteral: 1 survivor: split always returns a first line, so the fallback only satisfies noUncheckedIndexedAccess.
  const match = /:(\d+)\s*$/u.exec(lines[0] ?? "");
  return match === null ? undefined : Number(match[1]);
}

// `up -d --wait` pulls the image on a first run (about 450 MB for postgres:18) and then waits up to
// 30 s for the health check, so it gets ten minutes: a slow connection still finishes, and a hang
// costs minutes instead of the hours #910 lost. Every other call returns in seconds.
const upTimeoutMs = 10 * 60_000;
const defaultTimeoutMs = 2 * 60_000;

function runCompose(root: string, args: string[], timeoutMs: number, env = process.env) {
  const result = spawnSync("docker", ["compose", ...args], {
    encoding: "utf8",
    cwd: root,
    env,
    timeout: timeoutMs,
    // A compose CLI stuck on a dead daemon may not act on SIGTERM, and spawnSync would keep waiting.
    killSignal: "SIGKILL",
  });
  const out = `${result.stdout}${result.stderr}`.trim();
  // spawnSync types `error` as a plain Error; Node sets `code` on it.
  const code: unknown = result.error === undefined ? undefined : Reflect.get(result.error, "code");
  if (code === "ETIMEDOUT") {
    throw new Error(
      `docker compose ${args.join(" ")} timed out after ${timeoutMs / 1000}s:\n${out === "" ? "(no output)" : out}`,
    );
  }
  return { ok: result.status === 0, out, stdout: result.stdout };
}

function compose(
  root: string,
  name: string,
  args: string[],
  { env = process.env, timeoutMs = defaultTimeoutMs } = {},
) {
  return runCompose(root, ["-p", name, ...args], timeoutMs, env);
}

function runningPort(root: string, name: string): number | undefined {
  const result = compose(root, name, ["port", "postgres", "5432"]);
  return result.ok ? parsePort(result.out) : undefined;
}

function removeOrphans(root: string): void {
  // A failed listing has empty stdout, which names nothing; `up` then reports the real error.
  const { stdout } = runCompose(root, ["ls", "--all", "--format", "json"], defaultTimeoutMs);
  for (const name of orphanedProjects(stdout, existsSync)) {
    const down = compose(root, name, ["down", "--volumes"]);
    if (down.ok) console.log(`Removed ${name}, whose worktree is gone`);
    else console.warn(`Could not remove ${name}:\n${down.out}`);
  }
}

function start(root: string, name: string): void {
  removeOrphans(root);
  let port = runningPort(root, name);
  const reused = port !== undefined;
  if (port === undefined) {
    // Port 0 lets Docker choose a free host port.
    const up = compose(root, name, ["up", "-d", "--wait"], {
      env: { ...process.env, POSTGRES_PORT: "0" },
      timeoutMs: upTimeoutMs,
    });
    if (!up.ok) throw new Error(`docker compose -p ${name} up -d --wait failed:\n${up.out}`);
    port = runningPort(root, name);
    if (port === undefined) throw new Error(`${name} started but publishes no port for 5432`);
  }
  writeFileSync(
    join(root, ".env.test"),
    `DATABASE_URL=postgres://postgres:postgres@localhost:${port}/postgres\n`,
  );
  // Compose names a service's container <project>-<service>-<replica>. Saying whether it was
  // reused tells a caller sharing the worktree whether the container is theirs to stop.
  const verb = reused ? "Reused running" : "Started";
  console.log(`${verb} container ${name}-postgres-1 on port ${port}; wrote .env.test`);
}

function stop(root: string, name: string): void {
  const down = compose(root, name, ["down", "--volumes"]);
  if (!down.ok) throw new Error(`docker compose -p ${name} down failed:\n${down.out}`);
  rmSync(join(root, ".env.test"), { force: true });
  console.log(`Stopped ${name} and removed .env.test`);
}

const actions = new Map([
  ["start", start],
  ["stop", stop],
]);

export function main(
  args: string[],
  root: string = fileURLToPath(new URL("..", import.meta.url)),
): void {
  const name = projectName(root);
  const [command = "start", ...rest] = args;
  const action = rest.length === 0 ? actions.get(command) : undefined;
  if (action === undefined) {
    throw new Error(
      `Unknown arguments "${args.join(" ")}". Usage: node scripts/test-db.ts [start|stop]`,
    );
  }
  action(root, name);
}

if (import.meta.main) main(process.argv.slice(2));
