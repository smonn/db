import { expect, test } from "vitest";

const falsyValues = [
  { value: undefined, display: "undefined" },
  { value: null, display: "null" },
  { value: false, display: "false" },
  { value: 0, display: "+0" },
  { value: "", display: "''" },
  { value: Number.NaN, display: "NaN" },
  { value: 0n, display: "0n" },
];

const cases = falsyValues.flatMap(({ value, display }) =>
  ["some text", /some text/u].map((matcher) => ({ value, display, matcher })),
);

function throwValue(value: unknown): never {
  throw value;
}

test.each(cases)("toThrow($matcher) rejects $display", ({ value, display, matcher }) => {
  expect(() => {
    expect(() => throwValue(value)).toThrow(matcher);
  }).toThrow(`but got ${display}`);
});

test.each(cases)(
  "rejects.toThrow($matcher) rejects $display",
  async ({ value, display, matcher }) => {
    const assertRejection = async () => {
      await expect(Promise.resolve().then(() => throwValue(value))).rejects.toThrow(matcher);
    };
    await expect(assertRejection()).rejects.toThrow(`but got ${display}`);
  },
);
