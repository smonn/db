import { expect, test } from "vitest";
import { createVitest } from "vitest/node";
import { requireIsolation } from "./require-isolation.ts";

test("the repo's config refuses a run without isolation", async () => {
  await expect(createVitest({ isolate: false, watch: false })).rejects.toThrow(
    /^Run the tests with isolation on: .* reach the real gh$/u,
  );
});

test("allows a project with isolation", () => {
  expect(() => {
    requireIsolation({ config: { isolate: true } });
  }).not.toThrow();
});
