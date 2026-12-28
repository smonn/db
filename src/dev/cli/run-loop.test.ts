import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runLoop } from "./run-loop.ts";

/** A run that counts itself and waits for the test to finish it. */
function recorder() {
  const runs = { count: 0 };
  const gates: PromiseWithResolvers<void>[] = [];
  return {
    runs,
    run: (): Promise<void> => {
      runs.count += 1;
      const next = Promise.withResolvers<void>();
      gates.push(next);
      return next.promise;
    },
    /** Finishes the run in progress and lets the loop react. */
    finish: async (): Promise<void> => {
      gates.at(-1)?.resolve();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runLoop", () => {
  it("runs once at start", () => {
    const { runs, run } = recorder();

    runLoop({ run, quietMs: 100 });

    expect(runs.count).toBe(1);
  });

  it("starts one run once the quiet time has passed since the last change", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });
    await runs.finish();

    loop.changed();
    await vi.advanceTimersByTimeAsync(60);
    loop.changed();
    await vi.advanceTimersByTimeAsync(99);
    expect(runs.runs.count).toBe(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(runs.runs.count).toBe(2);
  });

  it("runs again for a change after the last run", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });
    await runs.finish();
    loop.changed();
    await vi.advanceTimersByTimeAsync(100);
    await runs.finish();

    loop.changed();
    await vi.advanceTimersByTimeAsync(100);

    expect(runs.runs.count).toBe(3);
  });

  it("queues at most one rerun for changes during a run, and starts it when the run ends", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });

    loop.changed();
    await vi.advanceTimersByTimeAsync(100);
    loop.changed();
    await vi.advanceTimersByTimeAsync(100);
    expect(runs.runs.count).toBe(1);
    await runs.finish();

    expect(runs.runs.count).toBe(2);
    await runs.finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(runs.runs.count).toBe(2);
  });

  it("leaves a queued rerun to the quiet timer while changes are still arriving", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });
    loop.changed();
    await vi.advanceTimersByTimeAsync(100);
    loop.changed();
    await vi.advanceTimersByTimeAsync(50);

    await runs.finish();
    expect(runs.runs.count).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(runs.runs.count).toBe(2);
    await runs.finish();
    await vi.advanceTimersByTimeAsync(1000);

    expect(runs.runs.count).toBe(2);
  });

  it("waits for quiet before a queued rerun that is still changing", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });

    loop.changed();
    await runs.finish();
    expect(runs.runs.count).toBe(1);
    await vi.advanceTimersByTimeAsync(100);

    expect(runs.runs.count).toBe(2);
  });

  it("keeps running after a run rejects", async () => {
    let runs = 0;
    const loop = runLoop({
      run: () => {
        runs += 1;
        return Promise.reject(new Error("boom"));
      },
      quietMs: 100,
    });
    await vi.advanceTimersByTimeAsync(0);

    loop.changed();
    await vi.advanceTimersByTimeAsync(100);

    expect(runs).toBe(2);
  });

  it("drops a queued rerun once stopped, and resolves when the run in progress ends", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });
    loop.changed();
    await vi.advanceTimersByTimeAsync(100);

    let stopped = false;
    void loop.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    await runs.finish();

    expect(stopped).toBe(true);
    expect(runs.runs.count).toBe(1);
  });

  it("leaves no timer behind once stopped, so the process can exit", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });
    await runs.finish();
    loop.changed();

    await loop.stop();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts nothing for a change once stopped", async () => {
    const runs = recorder();
    const loop = runLoop({ run: runs.run, quietMs: 100 });
    await runs.finish();
    await loop.stop();

    loop.changed();
    await vi.advanceTimersByTimeAsync(1000);

    expect(runs.runs.count).toBe(1);
  });
});
