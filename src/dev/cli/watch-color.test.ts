import { describe, expect, it } from "vitest";
import { useColor } from "./watch-log.ts";

describe("useColor", () => {
  it.each([
    [{}, true, true],
    [{}, false, false],
    [{ NO_COLOR: "" }, true, true],
    [{ NO_COLOR: "" }, false, false],
    [{ NO_COLOR: "1" }, true, false],
    [{ NO_COLOR: "1" }, false, false],
    [{ FORCE_COLOR: "1" }, false, true],
    [{ FORCE_COLOR: "1", NO_COLOR: "1" }, true, true],
    [{ FORCE_COLOR: "0" }, true, false],
    [{ FORCE_COLOR: "false" }, true, false],
    [{ FORCE_COLOR: "" }, true, true],
    [{ FORCE_COLOR: "" }, false, false],
  ])("env %j, tty %s gives %s", (env, tty, expected) => {
    expect(useColor(env, tty)).toBe(expected);
  });
});
