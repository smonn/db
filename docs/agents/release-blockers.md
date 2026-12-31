# Release blockers

Keep the manual hold on [#1025](https://github.com/smonn/db/pull/1025) or the next release PR until the maintainer verifies the gate below. Once verified, only open issues labeled `release-blocker` hold a release. Milestones guide scheduling. Closing an issue or removing the label clears its hold.

## Activate after merge

1. Run [Refresh release checks](../../.github/workflows/release-blockers.yml) on `main` from Actions to cover open PRs. Confirm an ordinary PR gets a passing **Release blockers** commit status. The workflow uses the repository token and runs only code from `main`.
2. Record the bot PR number and current head SHA. Set `sha` to that commit and inspect the latest status with `gh api "repos/smonn/db/commits/$sha/status" --jq '.statuses[] | select(.context == "Release blockers")'`. Follow `target_url` to the workflow run. Its summary must link every [open blocker](https://github.com/smonn/db/issues?q=is%3Aissue%20is%3Aopen%20label%3Arelease-blocker), including [#1059](https://github.com/smonn/db/issues/1059) if still open and labeled.
3. In Settings, under Rules and Rulesets, edit the active `main` ruleset. Add **Release blockers** to required status checks and verify the source matches the status posted by GitHub Actions. Keep **Required** and **Metadata**. Leave **Refresh PR heads** out of the ruleset. That job runs on the base branch and posts a [commit status independent of workflow check suites](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) on each target head.

## Verify before lifting the hold

- Confirm the merge box requires **Release blockers** and blocks merging while it fails. Check the effective rules with `gh api repos/smonn/db/rules/branches/main`.
- On one bot head SHA, verify a pass, then a failure when a real blocker appears, then a pass when the last blocker clears. Each refresh posts `pending` before reading issues. Confirm each issue event points to a new run and the merge box follows the latest result. Repeat on the new SHA if the head moves.
- Confirm workflow approval and a title edit leave the bot PR subject to the latest status. Edit an ordinary PR title and verify its status still passes. Confirm an unrelated issue event leaves a queued release refresh intact.
- Record the SHA, run links and ruleset evidence on [#1062](https://github.com/smonn/db/issues/1062) before closing it.
- Keep [ADR-0018](../adr/0018-release-please-from-pr-titles.md)'s manual workflow and publication approvals. A passing gate alone never authorizes a release.

After a blocker change, wait for the new status before merging. If the workflow cannot list PR heads or post `pending`, an older pass can remain visible. Once pending, a failed issue read posts a failure and a failed final write leaves the status pending. If a refresh fails, an event is missing, or automation changes a label without triggering Actions, hold the release and rerun **Refresh release checks** on `main`. Verify the new result on the current head before merging.
