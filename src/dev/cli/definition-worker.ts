// The Worker entry `loadDefinitionInWorker` starts. It loads one Definition, posts what it read,
// and ends.
import { parentPort, workerData } from "node:worker_threads";
import { loadDefinition } from "./definition-graph.ts";

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker_threads port, not a window: it takes no target origin.
parentPort?.postMessage(await loadDefinition(String(workerData)));
