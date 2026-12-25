// The Worker entry `loadDefinitionInWorker` starts. It loads one Definition, posts what it read,
// and ends.
import { registerHooks } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { importDefault } from "./definition-file.ts";
import { loadDefinition } from "./definition-graph.ts";

const loaded = await loadDefinition(String(workerData), { registerHooks, importDefault });
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker_threads port, not a window: it takes no target origin.
parentPort?.postMessage(loaded);
