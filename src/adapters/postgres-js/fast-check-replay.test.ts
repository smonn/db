import { describe, expect, it } from "vitest";
import { fastCheckReplay } from "./fast-check-replay.test-helper.ts";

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
