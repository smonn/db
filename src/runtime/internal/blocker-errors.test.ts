import { describe, expect, it } from "vitest";
import { UnmodeledBlockerError } from "../errors/index.ts";
import { explainBlockerError, type BlockerSource } from "./blocker-errors.ts";

function postgresError(code: string, message: string, detail?: string): Error {
  return Object.assign(new Error(message), { code, detail });
}

function messageOf(value: unknown): string {
  if (!(value instanceof Error)) throw new TypeError("expected an Error");
  return value.message;
}

const generated: BlockerSource = { kind: "generated" };

describe("explainBlockerError", () => {
  it("lists the blockers and names the hand edit for generated SQL", () => {
    const error = postgresError(
      "2BP01",
      "cannot drop table t",
      "view v depends on table t\nrule r depends on table t",
    );

    const mapped = explainBlockerError(error, { source: generated });

    expect(messageOf(mapped)).toBe(
      "cannot drop table t:\n  view v depends on table t\n  rule r depends on table t\nGenerate never uses CASCADE, so another object that depends on what it changes blocks it. Hand edit the Current migration to drop or change that object.",
    );
    expect(mapped).toHaveProperty("cause", error);
    expect(mapped).toBeInstanceOf(UnmodeledBlockerError);
  });

  it("words the hint for a hand edit", () => {
    const mapped = explainBlockerError(postgresError("2BP01", "cannot drop table t", "x"), {
      source: { kind: "hand-edited" },
    });

    expect(messageOf(mapped)).toMatch(
      /\nAnother object depends on what it changes\. Hand edit the Current/u,
    );
  });

  it("names the file and the new migration for a Committed file", () => {
    const mapped = explainBlockerError(
      postgresError("2BP01", "cannot drop table t", "view v depends on table t"),
      { source: { kind: "committed", filename: "000003-x.sql" } },
    );

    expect(messageOf(mapped)).toMatch(
      /\n000003-x\.sql rolled back\. .*fix it in a new migration\.$/u,
    );
  });

  it.each([
    "cannot alter type of a column used by a view or rule",
    "cannot alter type of a column used by a generated column",
  ])("maps the 0A000 variant %s", (message) => {
    const mapped = explainBlockerError(postgresError("0A000", message), { source: generated });

    expect(messageOf(mapped)).toMatch(/\nGenerate never uses CASCADE/u);
  });

  it("leaves out the blockers when Postgres gave no text detail", () => {
    const base = "cannot drop table t";

    for (const detail of [undefined, 3]) {
      const error = Object.assign(new Error(base), { code: "2BP01", detail });
      expect(messageOf(explainBlockerError(error, { source: generated }))).toMatch(
        /^cannot drop table t\nGenerate never uses CASCADE/u,
      );
    }
  });

  it("maps a retype blocker only under the 0A000 code", () => {
    const error = postgresError("42804", "cannot alter type of a column used by a view or rule");

    expect(explainBlockerError(error, { source: generated })).toBe(error);
  });

  it.each([null, undefined, { code: "2BP01", message: "cannot drop table t" }])(
    "passes the non-Error %j through unchanged",
    (value) => {
      expect(explainBlockerError(value, { source: generated })).toBe(value);
    },
  );

  it.each([
    postgresError("0A000", "cannot alter type of a column used in a policy definition"),
    postgresError("0A000", "cannot alter type of a column used in a trigger definition"),
    postgresError("0A000", "something else is unsupported"),
    postgresError("42804", "column cannot be cast"),
    new Error("plain"),
    "not an error",
  ])("passes %s through unchanged", (error) => {
    expect(explainBlockerError(error, { source: generated })).toBe(error);
  });
});
