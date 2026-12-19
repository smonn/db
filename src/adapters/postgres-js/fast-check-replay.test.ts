import { describe, expect, it } from "vitest";
import { fastCheckReplay, fastCheckRuns } from "./fast-check-replay.test-helper.ts";

describe("fastCheckReplay", () => {
  it("returns the params as they are when FC_SEED is unset or empty", () => {
    expect(fastCheckReplay({ numRuns: 5 }, {})).toStrictEqual({ numRuns: 5 });
    expect(fastCheckReplay({ numRuns: 5 }, { FC_SEED: "", FC_PATH: "" })).toStrictEqual({
      numRuns: 5,
    });
  });

  it("adds the seed and the path", () => {
    expect(fastCheckReplay({ numRuns: 5 }, { FC_SEED: "42", FC_PATH: "1:2" })).toStrictEqual({
      numRuns: 5,
      seed: 42,
      path: "1:2",
    });
  });

  it("replays the whole run when only the seed is set", () => {
    expect(fastCheckReplay({ numRuns: 5 }, { FC_SEED: "42" })).toStrictEqual({
      numRuns: 5,
      seed: 42,
    });
    expect(fastCheckReplay({ numRuns: 5 }, { FC_SEED: "42", FC_PATH: "" })).toStrictEqual({
      numRuns: 5,
      seed: 42,
    });
  });

  it.each(["abc", "12x", "1.5", "NaN"])("rejects the malformed seed %s", (seed) => {
    expect(() => fastCheckReplay({}, { FC_SEED: seed })).toThrow(
      `FC_SEED must be an integer, got "${seed}"`,
    );
  });

  it("rejects FC_PATH without FC_SEED", () => {
    expect(() => fastCheckReplay({}, { FC_PATH: "1:2" })).toThrow("FC_PATH needs FC_SEED");
    expect(() => fastCheckReplay({}, { FC_SEED: "", FC_PATH: "1:2" })).toThrow(
      "FC_PATH needs FC_SEED",
    );
  });
});

const fresh = (): number => 7;

describe("fastCheckRuns", () => {
  it("runs each seed numRuns times when FC_RUNS is unset or empty", () => {
    const runs = [
      { seed: 1, numRuns: 4 },
      { seed: 2, numRuns: 4 },
    ];
    expect(fastCheckRuns([1, 2], 4, {}, fresh)).toStrictEqual(runs);
    expect(fastCheckRuns([1, 2], 4, { FC_RUNS: "" }, fresh)).toStrictEqual(runs);
  });

  it("runs FC_RUNS times from one fresh seed when it is set", () => {
    expect(fastCheckRuns([1, 2], 4, { FC_RUNS: "300" }, fresh)).toStrictEqual([
      { seed: 7, numRuns: 300 },
    ]);
  });

  it("runs once from FC_SEED when it is set, so a replay runs one test", () => {
    expect(fastCheckRuns([1, 2], 4, { FC_SEED: "42" }, fresh)).toStrictEqual([
      { seed: 42, numRuns: 4 },
    ]);
    expect(fastCheckRuns([1, 2], 4, { FC_SEED: "42", FC_RUNS: "300" }, fresh)).toStrictEqual([
      { seed: 42, numRuns: 300 },
    ]);
  });

  it.each(["0", "-1", "1.5", "abc"])("rejects the malformed run count %s", (runs) => {
    expect(() => fastCheckRuns([1], 4, { FC_RUNS: runs }, fresh)).toThrow(
      `FC_RUNS must be a positive integer, got "${runs}"`,
    );
  });
});
