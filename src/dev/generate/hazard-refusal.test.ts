import { describe, expect, it } from "vitest";
import { HazardNotAcceptedError, hazardRefusalError } from "./hazard-refusal.ts";

function hazardRefusal(body: string, accepted: readonly string[]): string | undefined {
  return hazardRefusalError(body, accepted, "current.sql")?.message;
}

const sql = [
  'create table "public"."a" (id int);',
  "-- hazard: data_loss",
  'drop table "public"."b";',
  "-- hazard: rewrite",
  "-- hazard: access_exclusive_lock",
  'alter table "public"."c"',
  "  alter column n type bigint;",
  "",
].join("\n");

describe("hazardRefusal", () => {
  it("accepts a migration without hazard comments", () => {
    expect(hazardRefusal("create table a (n int);\n", [])).toBeUndefined();
  });

  it("accepts when every kind is named, including kinds the file doesn't use", () => {
    expect(hazardRefusal(sql, ["rewrite", "data_loss", "access_exclusive_lock"])).toBeUndefined();
  });

  it("groups the missing kinds by statement and prints one combined flag", () => {
    expect(hazardRefusal(sql, [])).toBe(
      [
        "current.sql has Hazards that --accept doesn't name:",
        '  data_loss: drop table "public"."b";',
        '  rewrite, access_exclusive_lock: alter table "public"."c" alter column n type bigint;',
        "to commit anyway, pass --accept data_loss,rewrite,access_exclusive_lock",
      ].join("\n"),
    );
  });

  it("lists each kind once per statement even when the SQL repeats", () => {
    const body = [
      "-- hazard: rewrite",
      "-- hazard: access_exclusive_lock",
      "-- hazard: rewrite",
      "select 1;",
      "-- hazard: data_loss",
      "-- hazard: rewrite",
      "select 1;",
    ].join("\n");

    const error = hazardRefusalError(body, [], "current.sql");

    expect(error?.message).toBe(
      [
        "current.sql has Hazards that --accept doesn't name:",
        "  rewrite, access_exclusive_lock: select 1;",
        "  data_loss, rewrite: select 1;",
        "to commit anyway, pass --accept rewrite,access_exclusive_lock,data_loss",
      ].join("\n"),
    );
    expect(error).toHaveProperty("kinds", ["rewrite", "access_exclusive_lock", "data_loss"]);
  });

  it("lists only the kinds still missing, and the flag keeps the ones already named", () => {
    expect(hazardRefusal(sql, ["data_loss", "rewrite"])).toBe(
      [
        "current.sql has Hazards that --accept doesn't name:",
        '  access_exclusive_lock: alter table "public"."c" alter column n type bigint;',
        "to commit anyway, pass --accept data_loss,rewrite,access_exclusive_lock",
      ].join("\n"),
    );
  });

  it("names an unknown kind apart from the flag, which can't accept it", () => {
    const typo = `${sql}-- hazard: dataloss\n-- hazard: dataloss\ndrop table "public"."d";\n`;

    expect(hazardRefusal(typo, ["data_loss", "rewrite"])).toBe(
      [
        "current.sql has Hazards that --accept doesn't name:",
        '  access_exclusive_lock: alter table "public"."c" alter column n type bigint;',
        'unknown Hazard kind "dataloss" in current.sql; fix or delete the comment',
        "to commit anyway, pass --accept data_loss,rewrite,access_exclusive_lock",
      ].join("\n"),
    );
  });

  it("refuses an unknown kind alone without a flag line", () => {
    expect(hazardRefusal('-- hazard: dataloss\ndrop table "public"."d";\n', ["data_loss"])).toBe(
      'unknown Hazard kind "dataloss" in current.sql; fix or delete the comment',
    );
  });

  it.each([
    ["indented", "  -- hazard: data_loss"],
    ["unspaced", "--hazard: data_loss"],
    ["recased", "-- Hazard: data_loss"],
    ["triple dash", "--- hazard: data_loss"],
  ])("refuses a %s comment, even when accept names every kind", (_name, comment) => {
    expect(hazardRefusal(`${comment}\ndrop table a;\n`, ["data_loss"])).toBe(
      `current.sql:1 looks like a Hazard comment but isn't one: ${JSON.stringify(comment)}; use "-- hazard: <kind>" above a statement or delete the line`,
    );
  });

  it("refuses a trailing and a mid-statement comment with their line numbers", () => {
    const body = [
      "create table a (n int); -- hazard: data_loss",
      "-- hazard: rewrite",
      "alter table a",
      "-- hazard: rewrite",
      "  alter column n type bigint;",
    ].join("\n");

    expect(hazardRefusal(body, ["data_loss", "rewrite"])).toBe(
      [
        `current.sql:1 looks like a Hazard comment but isn't one: ${JSON.stringify(body.split("\n")[0])}; use "-- hazard: <kind>" above a statement or delete the line`,
        `current.sql:4 looks like a Hazard comment but isn't one: "-- hazard: rewrite"; use "-- hazard: <kind>" above a statement or delete the line`,
      ].join("\n"),
    );
  });

  it("refuses an unpaired comment without suggesting --accept", () => {
    expect(hazardRefusal("create table a (n int);\n-- hazard: data_loss\n", [])).toBe(
      `current.sql:2 looks like a Hazard comment but isn't one: "-- hazard: data_loss"; use "-- hazard: <kind>" above a statement or delete the line`,
    );
  });

  it("refuses an exact comment inside an ungated multi-line statement", () => {
    expect(hazardRefusal("create table t (\n-- hazard: data_loss\na int\n);\n", [])).toBe(
      `current.sql:2 looks like a Hazard comment but isn't one: "-- hazard: data_loss"; use "-- hazard: <kind>" above a statement or delete the line`,
    );
  });

  it("doesn't refuse a plural prose comment or a hazards table", () => {
    expect(
      hazardRefusal("-- hazards: none here\ncreate table hazards (n int);\n", []),
    ).toBeUndefined();
  });
});

describe("hazardRefusalError", () => {
  it("names the file for stray, missing, and unknown kinds in one refusal", () => {
    const body = "--hazard: data_loss\n-- hazard: rewrite\n-- hazard: typo\nselect 1;";
    const error = hazardRefusalError(body, [], "/db/current.sql");

    expect(error?.message).toBe(
      [
        '/db/current.sql:1 looks like a Hazard comment but isn\'t one: "--hazard: data_loss"; use "-- hazard: <kind>" above a statement or delete the line',
        "/db/current.sql has Hazards that --accept doesn't name:",
        "  rewrite: select 1;",
        'unknown Hazard kind "typo" in /db/current.sql; fix or delete the comment',
        "to commit anyway, pass --accept rewrite",
      ].join("\n"),
    );
  });

  it("is undefined when every kind is named", () => {
    expect(
      hazardRefusalError(sql, ["rewrite", "data_loss", "access_exclusive_lock"], "current.sql"),
    ).toBeUndefined();
  });

  it("names each missing kind once, in order", () => {
    const error = hazardRefusalError(sql, ["rewrite"], "current.sql");

    expect(error).toBeInstanceOf(HazardNotAcceptedError);
    expect(error).toHaveProperty("kinds", ["data_loss", "access_exclusive_lock"]);
    expect(error?.message).toContain(
      "to commit anyway, pass --accept rewrite,data_loss,access_exclusive_lock",
    );
  });

  it("is a plain error when only a typo'd kind remains, which --accept can't fix", () => {
    const error = hazardRefusalError(
      '-- hazard: dataloss\ndrop table "public"."d";\n',
      ["data_loss"],
      "current.sql",
    );

    expect(error).not.toBeInstanceOf(HazardNotAcceptedError);
    expect(error?.message).toMatch(/^unknown Hazard kind "dataloss"/u);
  });

  it("is a plain error when only a stray Hazard-looking comment remains", () => {
    const error = hazardRefusalError(
      "create table a (n int);\n-- hazard: data_loss\n",
      [],
      "current.sql",
    );

    expect(error).not.toBeInstanceOf(HazardNotAcceptedError);
    expect(error?.message).toMatch(/looks like a Hazard comment/u);
  });
});
