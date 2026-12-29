// The Worker entry `loadDefinitionInWorker` starts. It loads one Definition, posts what it read,
// and ends.
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { importDefault } from "./definition-file.ts";
import { loadDefinition } from "./definition-graph.ts";

// Stryker disable next-line ObjectLiteral: 1 survivor: only a real Worker runs this file, where Stryker sees no coverage; the loader tests start one.
const loaded = await loadDefinition(String(workerData), { registerHooks, importDefault });
// Node reports an unhandled rejection only after the microtasks drain, so a turn lets one fail the load.
await setImmediate();
// Stryker disable next-line OptionalChaining: 1 survivor: a Worker always has its port.
parentPort?.postMessage(loaded); // oxlint-disable-line unicorn/require-post-message-target-origin -- a worker_threads port, not a window: it takes no target origin.
