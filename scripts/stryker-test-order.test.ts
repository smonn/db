import { describe, expect, test } from "vitest";
import { fastestFirst, type Entry } from "./stryker-test-order.ts";

const ran = (file: string, group: number, duration: number, failed = false): Entry<string> => ({
  file,
  group,
  timing: { duration, failed },
});

describe("fastestFirst", () => {
  test("runs the shortest file first", () => {
    const entries = [ran("slow", 1, 900), ran("fast", 1, 2), ran("mid", 1, 40)];
    expect(fastestFirst(entries)).toEqual(["fast", "mid", "slow"]);
  });

  test("runs a file whose last run failed before a faster one that passed", () => {
    const entries = [ran("fast", 1, 2), ran("killer", 1, 900, true)];
    expect(fastestFirst(entries)).toEqual(["killer", "fast"]);
  });

  test("keeps a later group last, even for its fast and failed files", () => {
    const entries = [ran("database", 2, 1, true), ran("unit", 1, 900)];
    expect(fastestFirst(entries)).toEqual(["unit", "database"]);
  });

  test("runs files that haven't run yet first, in the order given", () => {
    const entries = [ran("known", 1, 2), { file: "new b", group: 1 }, { file: "new a", group: 1 }];
    expect(fastestFirst(entries)).toEqual(["new b", "new a", "known"]);
  });
});
