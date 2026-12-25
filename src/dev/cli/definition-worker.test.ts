import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Stands in for the Worker's side of its port, which only a real Worker thread has.
const thread = vi.hoisted(() => ({
  parentPort: null as { postMessage: (message: unknown) => void } | null,
  workerData: "",
}));

vi.mock("node:worker_threads", () => thread);

let dir: string;

beforeEach(async () => {
  vi.resetModules();
  dir = await mkdtemp(join(tmpdir(), "smonn-db-worker-"));
  thread.workerData = join(dir, "definition.ts");
  await writeFile(thread.workerData, "export default { app: {} };\n");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("posts the Definition that workerData names", async () => {
  const postMessage = vi.fn<(message: unknown) => void>();
  thread.parentPort = { postMessage };

  await import("./definition-worker.ts");

  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ schemas: ["app"], renames: [] }),
  );
});

it("does nothing outside a Worker", async () => {
  thread.parentPort = null;

  await expect(import("./definition-worker.ts")).resolves.toBeDefined();
});
