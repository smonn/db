import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

RuleTester.describe = (name: string, run) => {
  describe(`${name} cases`, () => {
    run();
  });
};
RuleTester.it = it;

/** Runs a lint rule's cases as Vitest tests, on TypeScript modules. */
export const tester: RuleTester = new RuleTester({
  languageOptions: { sourceType: "module", parserOptions: { lang: "ts" } },
});
