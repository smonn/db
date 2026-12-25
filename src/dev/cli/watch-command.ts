import { nodeFileSystem } from "../../adapters/node/index.ts";
import { postgresJsConnect } from "../../adapters/postgres-js/index.ts";
import type { Project } from "./project.ts";
import { ignoreNotice, logToStderr, print, withDriver, type Driver } from "./run.ts";
import { onProcessInterrupt } from "./signals.ts";
import { watch } from "./watch.ts";
import { watchEvents } from "./watch-events.ts";
import { useColor, watchLog } from "./watch-log.ts";

/** `generate --watch`: a log of its own, or with `--json` NDJSON events (ADR-0032). */
export type WatchCommand = {
  readonly name: "generate";
  readonly watch: true;
  readonly config: string;
};

/** `startWatch` is `watch` itself, which only a test replaces. */
export function watchGenerate(
  project: Project,
  json: boolean,
  startWatch: typeof watch = watch,
): Promise<void> {
  return withDriver(project, (driver) => runWatch(driver, project, json, startWatch));
}

/**
 * Runs `generate --watch` until SIGINT or SIGTERM. The first signal drops the run's Shadow, waits for
 * the run in flight to end and report, then prints `stopped`; the process then dies of it. A second
 * signal kills the process at once, and Postgres rolls back the run's open transaction.
 */
async function runWatch(
  driver: Driver,
  project: Project,
  json: boolean,
  startWatch: typeof watch,
): Promise<void> {
  const controller = new AbortController();
  const log = logFor(json);
  let started = false;
  // One handler for the watch and each run's Shadow cleanup, so the process dies only after all.
  const onInterrupt = onProcessInterrupt();
  const watching = startWatch({
    driver,
    connect: postgresJsConnect(project.url, { onnotice: ignoreNotice }),
    fileSystem: nodeFileSystem(),
    definition: project.definitionFile,
    migrations: project.migrationsFolder,
    trackingSchema: project.trackingSchema,
    ...(project.strict === true ? { strict: { config: project.configPath } } : {}),
    log: logToStderr,
    onInterrupt,
    signal: controller.signal,
    onWatching: () => {
      started = true;
      log.watching(project.definitionFile, project.migrationsFolder);
    },
    report: (run) => {
      log.report(run);
    },
  });
  const unregister = onInterrupt(async () => {
    controller.abort();
    // Before `started`, watch may still be connecting, which the signal can't end.
    if (!started) return;
    await watching.catch(() => {});
    log.stopped(new Date());
  });
  try {
    await watching;
  } finally {
    unregister();
  }
}

function logFor(json: boolean) {
  const cwd = process.cwd();
  return json
    ? watchEvents({ out: print, cwd })
    : watchLog({
        out: print,
        err: logToStderr,
        color: useColor(process.env, process.stdout.isTTY && process.stderr.isTTY),
        cwd,
      });
}
