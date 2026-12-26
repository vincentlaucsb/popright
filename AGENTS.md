# Agent Notes

## Temporary Plans

Use `.temp/` for temporary working plans, migration notes, scratch checklists, and other short-lived coordination documents that should not be committed. The folder is intentionally ignored by git.

Keep durable project documentation in tracked files such as `README.md`, `DESIGN.md`, or focused docs that are meant to survive beyond the current task.

## Version Bumps

Use `npm run version:bump:major`, `npm run version:bump:minor`, or `npm run version:bump:patch` for package version changes. These aliases avoid npm flag-forwarding ambiguity. The underlying `scripts/bump-version.mjs` script must update every durable version reference it owns, including workspace package manifests, internal package dependency pins, and lockfile package metadata.

If a version reference cannot be updated by the script, record that exception in this section before relying on a manual bump. Include what file owns the exception and why it is intentionally outside the script.

## Releases

"Create a release" means publish a GitHub Release and let `.github/workflows/publish.yml` publish both npm packages.

1. Use the version bump commands above. Check the manifests, lockfile, exact React pin and tests. Open a PR and merge it into the default branch (`main` or `master`) after checks pass.
2. Fetch the merged branch, verify the intended commit and use a fresh numeric tag matching both packages, without a leading `v`. Publish a GitHub Release targeting that branch or the verified merge SHA. Never release from a feature branch or an unmerged commit.
3. Only a published GitHub Release starts npm publication. A draft or a tag push alone is incomplete. Let GitHub Actions publish core and React in order. A prerelease uses `next`, a stable release uses `latest`. Do not run a separate local npm publish.
4. Watch the workflow through completion. Check the release tag and both versions and dist-tags with npm. Verify a clean consumer resolves one Popright version. Report the GitHub Release link and any failures. If publishing fails, inspect both registry versions before retrying.

## Comments

Write comments as if future maintainers are smart but busy. Do not explain what the next line of code already says. Explain why a decision exists, what invariant must not be broken, and what browser or lifecycle edge case made the code take its shape.

Good comments:

- Document critical invariants, especially controller ownership, focus restoration, global listeners, same-event menu arbitration, submenu parent/child relationships, and package boundary assumptions.
- Explain surprising ordering, such as why candidate opens are delayed to a microtask or why a menu is measured while hidden.
- Name non-obvious tradeoffs, such as closing on scroll/resize instead of repositioning.
- Use JSDoc for exported classes, exported functions, public types, and private fields whose purpose is architectural rather than local.

Bad comments:

- Do not narrate obvious assignments, branches, or type names.
- Do not restate TypeScript annotations in prose.
- Do not leave comments that defend dead code, stale plans, or temporary hacks.
- Do not comment every private field by habit; comment private state only when it preserves a lifecycle rule or invariant.

When in doubt, delete the comment if the code can be renamed or reshaped to make the same idea obvious. Keep the comment when removing it would erase context that cannot be recovered from the code alone.
