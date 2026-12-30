# Release blockers

Keep the manual hold on [#1025](https://github.com/smonn/db/pull/1025) or the next release PR until the maintainer verifies the gate below. Once verified, only open issues labeled `release-blocker` hold a release. Milestones guide scheduling. Closing an issue or removing the label clears its hold.

## Activate after merge

1. In Actions, run [Refresh release checks](../../.github/workflows/release-blockers.yml) on `main` to cover PRs already open. Confirm an ordinary PR gets a passing **Release blockers** check. The workflow uses the repository token and runs only code from `main`.
2. Record the bot PR's number and current head SHA. Confirm **Release blockers** appears on that SHA and links each [open blocker](https://github.com/smonn/db/issues?q=is%3Aissue%20is%3Aopen%20label%3Arelease-blocker), including [#1059](https://github.com/smonn/db/issues/1059) if still open and labeled.
3. In Settings, under Rules and Rulesets, edit the active `main` ruleset. Add **Release blockers** from GitHub Actions to the required status checks. Keep **Required** and **Metadata**. The **Refresh PR heads** job runs on the base branch and reports the separate check on PR heads.

## Verify before lifting the hold

- Confirm the merge box requires **Release blockers** and blocks merging while it fails. Check the effective rules with `gh api repos/smonn/db/rules/branches/main`.
- On a real blocker change, confirm an issue event produces a new check run on the same head SHA. A late blocker turns a pass into a failure. The last blocker clearing restores a pass. If the head moved, verify again on the new SHA. Record the SHA, check links and ruleset evidence on [#1062](https://github.com/smonn/db/issues/1062).
- Keep [ADR-0018](../adr/0018-release-please-from-pr-titles.md)'s manual workflow and publication approvals. A passing gate alone never authorizes a release.

Refreshes run asynchronously. After a blocker change, wait for the new check before merging. If a refresh fails, an event is missing, or automation changes a label without triggering Actions, hold the release and run **Refresh release checks** on `main` again. An older pass can remain visible until the workflow starts a new check.
