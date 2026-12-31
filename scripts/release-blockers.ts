import { execFileSync } from "node:child_process";
import { array, field, number, parseJson, record, string } from "./github-json.ts";

type Connection = "issues" | "pullRequests";
type Node = { number: number; fields: Record<string, unknown> };

function readPage(page: Record<string, unknown>, key: Connection, more: boolean) {
  if ("errors" in page) throw new Error("GraphQL returned errors");
  const data = field(page, "data", record, "$");
  const repo = field(data, "repository", record, "$.data");
  const result = field(repo, key, record, "$.data.repository");
  const info = field(result, "pageInfo", record, key);
  if (info["hasNextPage"] !== more) throw new Error(`Incomplete ${key} pagination`);
  return {
    total: field(result, "totalCount", number, key),
    items: field(result, "nodes", array(record), key).map((fields) => ({
      number: field(fields, "number", number, key),
      fields,
    })),
  };
}

function queryPages(key: Connection): Record<string, unknown>[] {
  const filter = key === "issues" ? ', labels:["release-blocker"]' : "";
  const selection = key === "issues" ? "url" : "headRefName headRefOid isCrossRepository";
  const query = `query($owner:String!, $name:String!, $endCursor:String) {
    repository(owner:$owner, name:$name) {
      ${key}(states:OPEN${filter}, first:100, after:$endCursor) {
        totalCount nodes { number ${selection} } pageInfo { hasNextPage endCursor }
      }
    }
  }`;
  const text = execFileSync(
    "gh",
    [
      "api",
      "graphql",
      "--paginate",
      "--slurp",
      "-F",
      "owner={owner}",
      "-F",
      "name={repo}",
      "-f",
      `query=${query}`,
    ],
    { encoding: "utf8" },
  );
  return array(record)(parseJson(text, "gh api graphql"), "$");
}

function nodes(key: Connection): Node[] {
  const pages = queryPages(key).map((page, i, all) => readPage(page, key, i !== all.length - 1));
  const items = pages.flatMap((page) => page.items);
  const unique = new Set(items.map((item) => item.number));
  if (
    pages.length === 0 ||
    unique.size !== items.length ||
    pages.some((page) => page.total !== items.length)
  ) {
    throw new Error(`Incomplete ${key} list`);
  }
  return items;
}

function status(
  shas: Set<string>,
  state: "pending" | "success" | "failure",
  description: string,
): void {
  const input = JSON.stringify({
    context: "Release blockers",
    state,
    description,
    target_url: string(process.env["RUN_URL"], "RUN_URL"),
  });
  for (const sha of shas) {
    execFileSync(
      "gh",
      ["api", "-X", "POST", `repos/{owner}/{repo}/statuses/${sha}`, "--input", "-"],
      {
        input,
      },
    );
  }
}

function readLinks(): string[] {
  return nodes("issues").map(
    (issue) => `- [#${issue.number}](${field(issue.fields, "url", string, "issue")})`,
  );
}

function refresh(releases: Set<string>): void {
  status(releases, "pending", "Checking release blockers.");
  let links: string[];
  try {
    links = readLinks();
  } catch (error) {
    status(releases, "failure", "Could not read all release blockers.");
    throw error;
  }
  if (links.length === 0) {
    status(releases, "success", "No open issues labeled release-blocker.");
  } else {
    console.log(`## Open release blockers\n\n${links.join("\n")}`);
    status(releases, "failure", `Open release blockers (${links.length}). See the run summary.`);
  }
}

function head(pr: Node) {
  const branch = field(pr.fields, "headRefName", string, "pr");
  const fork = pr.fields["isCrossRepository"];
  if (typeof fork !== "boolean") throw new TypeError("Missing isCrossRepository");
  return {
    number: String(pr.number),
    sha: field(pr.fields, "headRefOid", string, "pr"),
    release: !fork && branch.startsWith("release-please--"),
  };
}

export function main(target: string): void {
  const prs = nodes("pullRequests").map((pr) => head(pr));
  const releases = new Set(prs.filter((pr) => pr.release).map((pr) => pr.sha));
  const requested = prs.filter((pr) => target === "all" || target === pr.number);
  if (releases.size > 0 && (target === "releases" || requested.some((pr) => pr.release))) {
    refresh(releases);
  }
  // Required checks belong to commits. A second PR at the same SHA must not clear a hold.
  const ordinary = new Set(requested.map((pr) => pr.sha).filter((sha) => !releases.has(sha)));
  status(ordinary, "success", "Ordinary pull request.");
}

if (import.meta.main) main(string(process.env["CHECK_TARGET"], "CHECK_TARGET"));
