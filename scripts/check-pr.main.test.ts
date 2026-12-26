import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OpenPrAdd } from "./check-adr-clash.ts";
import { main, type ChangedAdr } from "./check-pr.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn<typeof execFileSync>() }));

const env = { PR_TITLE: "docs(adr): propose x", PR_BRANCH: "chore/x" };
const adds = (file: string): ChangedAdr => ({ file, status: "proposed", added: true });
const adrs: ChangedAdr[] = [
  { file: "docs/adr/0030-x.md", status: "proposed", added: false, baseStatus: "proposed" },
  adds("docs/adr/0031-x.md"),
];

describe("main inputs", () => {
  beforeEach(() => {
    vi.mocked(execFileSync).mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  test("fails when only PR_BRANCH is set", () => {
    main({ PR_BRANCH: "chore/x" });
    expect(console.error).toHaveBeenCalledWith("Set PR_TITLE and PR_BRANCH");
    expect(process.exitCode).toBe(1);
  });

  test("leaves the ADR title rule unchecked without PR_DIFF_BASE", () => {
    main({ ...env, PR_TITLE: "docs(adr): accept x" });
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  test("reports a closing keyword in PR_BODY that names another repository", () => {
    main({ ...env, PR_BODY: "Closes other/repo#7" });
    expect(console.error).toHaveBeenCalledWith(
      'PR body closes other/repo#7 outside smonn/db: "Closes other/repo#7"',
    );
    expect(process.exitCode).toBe(1);
    expect(execFileSync).not.toHaveBeenCalled();
  });

  test.each([
    "Closes #945",
    "Fixes: SMONN/DB#945",
    "Resolved https://github.com/smonn/db/issues/945",
  ])("rejects a wayfinder issue closed by %s", (body) => {
    vi.mocked(execFileSync).mockReturnValue("enhancement\nwayfinder:grilling\n");
    main({ ...env, PR_BODY: body });
    expect(execFileSync).toHaveBeenCalledExactlyOnceWith(
      "gh",
      [
        "api",
        "repos/smonn/db/issues/945",
        "--jq",
        "select(.pull_request == null) | .labels[].name",
      ],
      { encoding: "utf8" },
    );
    expect(console.error).toHaveBeenCalledWith(
      "PR body closes wayfinder issue #945. Use Related to #945 and resolve the ticket as docs/agents/issue-tracker.md describes.",
    );
    expect(process.exitCode).toBe(1);
  });

  test("passes a PR_BODY that closes an ordinary issue here", () => {
    vi.mocked(execFileSync).mockReturnValue("enhancement\narea:tooling\nwayfinder\n");
    main({ ...env, PR_BODY: "Closes smonn/db#7" });
    expect(execFileSync).toHaveBeenCalledOnce();
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  test("reports a failed issue lookup alongside the other closing diagnostics", () => {
    vi.mocked(execFileSync)
      .mockReturnValueOnce("wayfinder:grilling\n")
      .mockImplementationOnce(() => {
        throw new Error("gh: Not Found (HTTP 404)");
      })
      .mockReturnValueOnce("wayfinder:grilling\n");
    main({ ...env, PR_BODY: "Closes #945, fixes #99999999 and resolves #946" });
    expect(vi.mocked(console.error).mock.calls).toEqual([
      [
        "PR body closes wayfinder issue #945. Use Related to #945 and resolve the ticket as docs/agents/issue-tracker.md describes.",
      ],
      ["Could not check labels for smonn/db#99999999"],
      [
        "PR body closes wayfinder issue #946. Use Related to #946 and resolve the ticket as docs/agents/issue-tracker.md describes.",
      ],
    ]);
    expect(process.exitCode).toBe(1);
  });

  test("passes a Related to mention without looking up labels", () => {
    main({ ...env, PR_BODY: "Related to #945" });
    expect(execFileSync).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  test.each([
    [
      "the PR template",
      readFileSync(new URL("../.github/pull_request_template.md", import.meta.url), "utf8"),
    ],
    ["a Related to mention", "Related to #945\n<!--\nCloses #945\n-->"],
  ])("ignores hidden closing keywords in %s", (_name, body) => {
    vi.mocked(execFileSync).mockReturnValue("wayfinder:grilling\n");
    main({ ...env, PR_BODY: body });
    expect(execFileSync).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  test("reports visible outside closures between hidden comments", () => {
    main({
      ...env,
      PR_BODY: "<!-- Closes a/b#1 -->\nCloses<!-- note --> other/repo#7\n<!-- fixes #945 -->",
    });
    expect(execFileSync).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      'PR body closes other/repo#7 outside smonn/db: "Closes other/repo#7"',
    );
    expect(process.exitCode).toBe(1);
  });

  test("passes a same-repository pull request URL without looking up issue labels", () => {
    main({ ...env, PR_BODY: "Closes https://github.com/smonn/db/pull/951" });
    expect(execFileSync).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  test("lists open PRs when the PR adds one ADR among others", () => {
    const readOpenAdds = vi.fn<(exclude: string) => OpenPrAdd[]>(() => [
      { pr: 9, file: "docs/adr/0031-y.md" },
    ]);
    main({ ...env, PR_DIFF_BASE: "HEAD^1", PR_NUMBER: "5" }, () => adrs, readOpenAdds);
    expect(readOpenAdds).toHaveBeenCalledWith("5");
    expect(console.error).toHaveBeenCalledWith(
      "docs/adr/0031-x.md reuses ADR number 0031, which open PR #9 adds as docs/adr/0031-y.md",
    );
  });

  test("reports no clash when the PR adds no ADR", () => {
    const readOpenAdds = vi.fn<(exclude: string) => OpenPrAdd[]>(() => []);
    main({ ...env, PR_DIFF_BASE: "HEAD^1", PR_NUMBER: "5" }, () => adrs.slice(0, 1), readOpenAdds);
    expect(console.error).not.toHaveBeenCalled();
  });

  test("lists no open PRs without PR_DIFF_BASE", () => {
    const readOpenAdds = vi.fn<(exclude: string) => OpenPrAdd[]>(() => []);
    main({ ...env, PR_NUMBER: "5" }, () => [adds("docs/adr/0031-x.md")], readOpenAdds);
    expect(readOpenAdds).not.toHaveBeenCalled();
  });
});
