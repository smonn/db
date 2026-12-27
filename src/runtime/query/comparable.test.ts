import { describe, expect, it } from "vitest";
import { defineDatabase, defineDomain, defineEnum, defineTable } from "../definition/index.ts";
import { assertComparable } from "./value-forms.ts";

const mood = defineEnum(["sad", "ok"]);
const twin = defineEnum(["sad", "ok"]);
const moodDomain = defineDomain((c) => c.enum(mood));
const twinDomain = defineDomain((c) => c.enum(twin));
const textDomain = defineDomain((c) => c.text());
const t = defineTable((c) => ({
  mood: c.enum(mood),
  twin: c.enum(twin),
  moodDomain: c.domain(moodDomain),
  twinDomain: c.domain(twinDomain),
  moods: c.enum(mood).array(),
  twins: c.enum(twin).array(),
  integer: c.integer(),
  numeric: c.numeric(10, 2),
  integers: c.integer().array(),
  numerics: c.numeric().array(),
  preciseNumerics: c.numeric(10, 2).array(),
  bigints: c.bigint().array(),
  text: c.text(),
  texts: c.text().array(),
  varchars: c.varchar(10).array(),
  longVarchars: c.varchar(20).array(),
  textDomain: c.domain(textDomain),
  textDomains: c.domain(textDomain).array(),
}));

const { table } = defineDatabase({ public: { table: t } }).public;
type Key = keyof typeof table.columns;

const compare = (left: Key, right: Key) => () => {
  assertComparable(
    { source: { table, alias: "t", key: left }, definition: table.columns[left] },
    { source: { table, alias: "u", key: right }, definition: table.columns[right] },
  );
};

describe("assertComparable", () => {
  it("passes the pairs Postgres compares", () => {
    expect(compare("mood", "mood")).not.toThrow();
    expect(compare("moods", "moods")).not.toThrow();
    expect(compare("integer", "numeric")).not.toThrow();
    expect(compare("text", "textDomain")).not.toThrow();
    expect(compare("varchars", "longVarchars")).not.toThrow();
    expect(compare("numerics", "preciseNumerics")).not.toThrow();
    expect(compare("moodDomain", "moodDomain")).not.toThrow();
    expect(compare("moodDomain", "mood")).not.toThrow();
    expect(compare("mood", "moodDomain")).not.toThrow();
  });

  it("refuses an enum, a domain over one, or an array against any other type, naming both", () => {
    expect(compare("mood", "twin")).toThrow(
      'Can\'t compare "t"."mood" with "u"."twin": Postgres compares an enum, a domain over one, or an array only with the identical type',
    );
    expect(compare("moodDomain", "twin")).toThrow(
      'Can\'t compare "t"."moodDomain" with "u"."twin"',
    );
    expect(compare("moodDomain", "twinDomain")).toThrow(
      'Can\'t compare "t"."moodDomain" with "u"."twinDomain"',
    );
    expect(compare("mood", "twinDomain")).toThrow(
      'Can\'t compare "t"."mood" with "u"."twinDomain"',
    );
    expect(compare("moods", "twins")).toThrow('Can\'t compare "t"."moods" with "u"."twins"');
    expect(compare("integers", "bigints")).toThrow(
      'Can\'t compare "t"."integers" with "u"."bigints"',
    );
    expect(compare("texts", "varchars")).toThrow('Can\'t compare "t"."texts" with "u"."varchars"');
    expect(compare("texts", "textDomains")).toThrow(
      'Can\'t compare "t"."texts" with "u"."textDomains"',
    );
    expect(compare("moods", "mood")).toThrow('Can\'t compare "t"."moods" with "u"."mood"');
    expect(compare("text", "texts")).toThrow('Can\'t compare "t"."text" with "u"."texts"');
  });
});
