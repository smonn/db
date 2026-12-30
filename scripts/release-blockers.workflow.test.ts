import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const workflow = readFileSync(".github/workflows/release-blockers.yml", "utf8");

test("refreshes on PR and issue transitions and after Release creates a bot head", () => {
  expect(workflow).toContain("pull_request_target:\n    types: [opened, reopened, synchronize]");
  expect(workflow).toContain("issues:\n    types: [opened, reopened, closed, labeled, unlabeled]");
  expect(workflow).toContain(
    "if: github.event_name != 'issues' || github.event.label.name == 'release-blocker' || contains(github.event.issue.labels.*.name, 'release-blocker')",
  );
  expect(workflow).toContain("workflow_run:\n    workflows: [Release]\n    types: [completed]");
  expect(readFileSync(".github/workflows/release.yml", "utf8")).toMatch(/^name: Release$/mu);
  expect(workflow).toContain("workflow_dispatch:");
  expect(workflow).toContain(
    "CHECK_TARGET: ${{ github.event_name == 'workflow_dispatch' && 'all' || github.event.pull_request.number || 'releases' }}",
  );
});

test("serializes release refreshes without dropping an unrelated PR's check", () => {
  expect(workflow).toContain(
    "group: release-blockers-${{ github.event.pull_request.head.repo.full_name == github.repository && startsWith(github.head_ref, 'release-please--') && 'releases' || github.event.pull_request.number || 'releases' }}",
  );
  expect(workflow).toContain("cancel-in-progress: false");
});

test("only writes statuses and runs the script from main without installing PR code", () => {
  const mutation = readFileSync(".github/workflows/mutation.yml", "utf8");
  for (const step of workflow.matchAll(/uses: actions\/\S+@[a-f0-9]{40}/gu)) {
    expect(mutation).toContain(step[0]);
  }
  expect(workflow.match(/^ +\S+: write$/gmu)).toEqual(["  statuses: write"]);
  expect(workflow).toContain("ref: refs/heads/main");
  expect(workflow).toContain("persist-credentials: false");
  expect(workflow).toContain(
    "RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}",
  );
  expect(workflow.match(/^ +run: .+$/gmu)).toEqual([
    '        run: node scripts/release-blockers.ts >> "$GITHUB_STEP_SUMMARY"',
  ]);
  expect(workflow).not.toMatch(/^ +name: Release blockers$/mu);
});
