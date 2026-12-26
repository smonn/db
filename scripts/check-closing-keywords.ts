import { execFileSync } from "node:child_process";

const home = "smonn/db";
const slug = "[\\w.-]+/[\\w.-]+";
const keyword = "(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)";
const closingPattern = new RegExp(
  `\\b${keyword}:?\\s+(?:(${slug})?#|https://github\\.com/(${slug})/(issues|pull)/)(\\d+)`,
  "giu",
);

/** Reject closures outside smonn/db (#505) and wayfinder closures that bypass the map (#963). */
export function checkClosingKeywords(body: string): string[] {
  const closures = body.replaceAll(/<!--.*?-->/gsu, "").matchAll(closingPattern);
  return [...closures].flatMap(([match, shortRepo, urlRepo, kind, number]) => {
    const repo = shortRepo ?? urlRepo ?? home;
    if (repo.toLowerCase() !== home) {
      return [`PR body closes ${repo}#${number} outside ${home}: "${match}"`];
    }
    return kind === "pull" ? [] : checkIssue(`${number}`);
  });
}

function checkIssue(number: string): string[] {
  try {
    const labels = execFileSync(
      "gh",
      [
        "api",
        `repos/${home}/issues/${number}`,
        "--jq",
        "select(.pull_request == null) | .labels[].name",
      ],
      { encoding: "utf8" },
    );
    if (!labels.split("\n").some((label) => label.startsWith("wayfinder:"))) return [];
    return [
      `PR body closes wayfinder issue #${number}. Use Related to #${number} and resolve the ticket as docs/agents/issue-tracker.md describes.`,
    ];
  } catch {
    return [`Could not check labels for ${home}#${number}`];
  }
}
