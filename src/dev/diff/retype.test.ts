import { describe, expect, it } from "vitest";
import { HAZARD_KINDS } from "./hazards.ts";
import { retypeHazards, retypeOf, type DomainType } from "./retype.ts";

describe("retypeOf", () => {
  const enums = new Set(["public.mood", "public.feeling"]);
  const domains = new Map<string, DomainType>([
    ["public.calm", { base: "public.mood", constrained: false }],
  ]);
  const retype = (before: string, after: string) => retypeOf(before, after, enums, domains);
  const rewrite = ["rewrite", "access_exclusive_lock"];

  it.each([
    ["text", "public.mood"],
    ["character(3)", "public.mood"],
    ["character varying(9)[]", "public.mood[]"],
    ["public.feeling", "public.mood"],
  ])("casts %s to %s with USING", (before, after) => {
    expect(retype(before, after)).toStrictEqual({
      using: true,
      hazards: rewrite,
      keepsForeignKey: false,
    });
  });

  it.each([
    ["public.mood", "text"],
    ["text", "public.mood[]"],
    ["integer", "public.mood"],
    ["citext", "public.mood"],
    ["text", "public.calm"],
  ])("casts %s to %s with no USING", (before, after) => {
    expect(retype(before, after).using).toBe(false);
  });

  it.each([
    ["integer", "bigint"],
    ["text", "character varying(9)"],
    ["numeric(10,2)", "numeric(12,2)"],
  ])("keeps a foreign key from %s to %s", (before, after) => {
    expect(retype(before, after).keepsForeignKey).toBe(true);
  });

  it.each([
    ["integer", "citext"],
    ["citext", "text"],
    ["public.nothing", "public.other"],
    ["citext[]", "text[]"],
  ])("gives a type it doesn't know, %s to %s, every Hazard and no foreign key", (before, after) => {
    expect(retype(before, after)).toStrictEqual({
      using: false,
      hazards: HAZARD_KINDS,
      keepsForeignKey: false,
    });
  });
});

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
