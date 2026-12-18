import { expect, it } from "vitest";

import { postgresJsTypes } from "./value-types.ts";

// Too slow under Stryker's instrumentation for the default timeout, so it skips itself there;
// value-text.test.ts kills the mutants.
const underStryker = process.env["STRYKER_MUTATOR_WORKER"] !== undefined;

it.skipIf(underStryker)("reads a 10 MB escape-format bytea string", () => {
  const size = 10 * 1024 * 1024;
  const bytes = postgresJsTypes.bytea.parse(`${"a".repeat(size - 1)}\\\\`);
  expect(bytes).toHaveLength(size);
  expect(bytes[0]).toBe(0x61);
  expect(bytes[size - 1]).toBe(0x5c);
});
