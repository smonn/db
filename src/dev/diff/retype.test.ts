import { describe, expect, it } from "vitest";
import { HAZARD_KINDS } from "./hazards.ts";
import { retypeHazards } from "./retype.ts";

describe("retypeHazards for arrays", () => {
  const rewrite = ["rewrite", "access_exclusive_lock"];

  it("rewrites on any element change, even one that widens a length", () => {
    expect(retypeHazards("character varying(20)[]", "character varying(40)[]")).toStrictEqual(
      rewrite,
    );
    expect(retypeHazards("character varying(20)[]", "text[]")).toStrictEqual(rewrite);
    expect(retypeHazards("integer[]", "bigint[]")).toStrictEqual(rewrite);
  });

  it("keeps the element pair's data_loss rule", () => {
    expect(retypeHazards("numeric(10,2)[]", "integer[]")).toStrictEqual(["data_loss", ...rewrite]);
    expect(retypeHazards("timestamp with time zone[]", "date[]")).toContain("data_loss");
    expect(retypeHazards("bigint[]", "integer[]")).not.toContain("data_loss");
  });

  it("reads an enum element, keeping the enum pair's rule", () => {
    const enums = new Set(["public.mood", "public.feeling"]);

    expect(retypeHazards("public.mood[]", "text[]", enums)).toStrictEqual(rewrite);
    expect(retypeHazards("public.mood[]", "public.feeling[]", enums)).toStrictEqual(rewrite);
    expect(retypeHazards("public.mood[]", "integer[]", enums)).toStrictEqual(HAZARD_KINDS);
  });

  it("flags every hazard from a scalar to an array and back", () => {
    expect(retypeHazards("integer", "integer[]")).toStrictEqual(HAZARD_KINDS);
    expect(retypeHazards("integer[]", "integer")).toStrictEqual(HAZARD_KINDS);
    expect(retypeHazards("text", "character varying(5)[]")).toStrictEqual(HAZARD_KINDS);
    expect(retypeHazards("public.mood", "public.mood[]", new Set(["public.mood"]))).toStrictEqual(
      HAZARD_KINDS,
    );
  });
});
