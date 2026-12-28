import { expect, it } from "vitest";
import { HAZARD_KINDS, REWRITE } from "./hazards.ts";
import { retypeHazards } from "./retype.ts";

const enums = new Set(["public.mood"]);

it("flags every hazard for an enum and a type that only contains a text type's name", () => {
  expect(retypeHazards("citext", "public.mood", enums)).toStrictEqual(HAZARD_KINDS);
  expect(retypeHazards("text[]", "public.mood", enums)).toStrictEqual(HAZARD_KINDS);
});

it.each(["character", "character(1)", "character(10)", "character varying(255)"])(
  "flags %s to an enum and back as a rewrite",
  (type) => {
    expect(retypeHazards(type, "public.mood", enums)).toStrictEqual(REWRITE);
    expect(retypeHazards("public.mood", type, enums)).toStrictEqual(REWRITE);
  },
);
