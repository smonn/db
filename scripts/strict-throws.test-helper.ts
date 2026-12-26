import { chai } from "vitest";

// Vitest routes text and regex assertions through Chai's throws, which skips falsy errors.
chai.Assertion.overwriteMethod(
  "throws",
  (original: (this: Chai.AssertionStatic, ...args: unknown[]) => unknown) =>
    function (this: Chai.AssertionStatic, ...args: unknown[]): unknown {
      const result = original.apply(this, args);
      const [expected] = args;
      if (
        (typeof expected === "string" || expected instanceof RegExp) &&
        chai.util.flag(this, "negate") !== true
      ) {
        // Chai replaces the assertion's subject with the caught value.
        const thrown: unknown = chai.util.flag(this, "object");
        this.assert(
          Boolean(thrown),
          "expected a thrown message matching #{exp}, but got #{act}",
          "",
          expected,
          thrown,
          false,
        );
      }
      return result;
    },
);
