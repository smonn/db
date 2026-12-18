import { describe, expect, it } from "vitest";

import { parseBytea } from "./value-text.ts";

// Too slow under Stryker's instrumentation for the default timeout, so vitest.config.ts leaves
// `.large.test.ts` files out of mutation runs; value-text.test.ts kills the mutants.
describe("parseBytea on large input", () => {
  it("reads a 10 MB escape-format string", () => {
    const size = 10 * 1024 * 1024;
    const bytes = parseBytea(`${"a".repeat(size - 1)}\\\\`);
    expect(bytes).toHaveLength(size);
    expect(bytes[0]).toBe(0x61);
    expect(bytes[size - 1]).toBe(0x5c);
  });
});
