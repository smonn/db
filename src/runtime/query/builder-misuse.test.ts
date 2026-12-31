import { expect, it } from "vitest";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { from, insert, update } from "./index.ts";

const { users } = defineDatabase({
  public: { users: defineTable((c) => ({ name: c.text() })) },
}).public;

it.each([
  ["asc", /^asc expects an options object$/u],
  ["desc", /^desc expects an options object$/u],
] as const)("names %s when the options are null", (direction, message) => {
  expect.assertions(1);
  from(users).orderBy(({ name }) => {
    expect((): unknown => Reflect.apply(name[direction], name, [null])).toThrow(message);
    return name;
  });
});

it("explains that valuesMany takes an array", () => {
  const builder = insert(users);
  expect((): unknown =>
    Reflect.apply(Reflect.get(builder, "valuesMany"), builder, [{ name: "Ada" }]),
  ).toThrow(/^valuesMany expects an array of rows$/u);
});

it.each([undefined, "Ada"])("refuses an update.set callback returning %s", (result) => {
  const builder = update(users);
  expect((): unknown =>
    Reflect.apply(Reflect.get(builder, "set"), builder, [{ name: () => result }]),
  ).toThrow(/^update\.set callback must return an Expr$/u);
});
