import { expect, test } from "vitest";
import requireIsolation from "./require-isolation.ts";

test("refuses a run without isolation", () => {
  expect(() => {
    requireIsolation({ config: { isolate: false } });
  }).toThrow(/^Run the tests with isolation on: .* reach the real gh$/u);
});

test("allows a run with isolation", () => {
  expect(() => {
    requireIsolation({ config: { isolate: true } });
  }).not.toThrow();
});
