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

function write(body: object, id?: number): string {
  const checks = "repos/{owner}/{repo}/check-runs";
  const request = id === undefined ? ["POST", checks] : ["PATCH", `${checks}/${id}`];
  return execFileSync("gh", ["api", "-X", ...request, "--input", "-"], {
    encoding: "utf8",
    input: JSON.stringify(body),
  });
}

function create(sha: string, state: { status: "in_progress" } | { conclusion: "success" }): string {
  return write({ name: "Release blockers", head_sha: sha, ...state });
}

function start(sha: string): number {
  const text = create(sha, { status: "in_progress" });
  return field(record(parseJson(text, "check run"), "$"), "id", number, "$");
}

function finish(ids: number[], result: object): void {
  for (const id of ids) write(result, id);
}

function readLinks(): string[] {
  return nodes("issues").map(
    (issue) => `- [#${issue.number}](${field(issue.fields, "url", string, "issue")})`,
  );
}

function refresh(ids: number[]): void {
  let links: string[];
  try {
    links = readLinks();
  } catch (error) {
    finish(ids, {
      conclusion: "failure",
      output: {
        title: "Release blockers unknown",
        summary: "Could not read all release blockers.",
      },
    });
    throw error;
  }
  finish(
    ids,
    links.length === 0
      ? {
          conclusion: "success",
          output: {
            title: "No release blockers",
            summary: "No open issues labeled release-blocker.",
          },
        }
      : {
          conclusion: "failure",
          output: { title: "Open release blockers", summary: links.join("\n") },
        },
  );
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
    refresh([...releases].map((sha) => start(sha)));
  }
  // Required checks belong to commits. A second PR at the same SHA must not clear a hold.
  for (const pr of requested) {
    if (!releases.has(pr.sha)) {
      create(pr.sha, { conclusion: "success" });
    }
  }
}

if (import.meta.main) main(string(process.env["CHECK_TARGET"], "CHECK_TARGET"));
