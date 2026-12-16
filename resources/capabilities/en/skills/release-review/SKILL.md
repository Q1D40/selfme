---
name: release-review
description: "Verify versions, builds, installation, and release notes. Use this when preparing installers or a release."
---

# Release review

Use this when preparing installers or a release.

## Method

1. Confirm target platforms, architectures, versions, metadata and release scope.
2. Build from a known state and inspect the actual packaged assets and dependencies.
3. Test installation, first launch, reopening, upgrades and data recovery where possible.
4. Check release notes, checksums and distribution targets. Remove only owned temporary artifacts.

## Practical details

- Keep signing credentials outside logs and repositories.
- Obtain explicit authorization for publishing or external distribution.

## Before finishing

- Match package identity and version to release records.
- Separate packaged, installed and actually tested targets.
- Document remaining blockers and recovery paths.

## Deliverable

Artifacts, release notes and verification results.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Experience and delivery verification guide](../../plugins/quality-delivery/references/verification.md)
- [Verification path examples](../../plugins/quality-delivery/assets/checks.csv)
- [Delivery file checksum script](../../../plugins/quality-delivery/scripts/file_manifest.mjs)

## Example

Check first launch and SQLite recovery in a packaged macOS app.

## References

- [Semantic Versioning](https://semver.org/)
- [Managing GitHub releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
- [Packaging and distribution with Electron](https://www.electronjs.org/docs/latest/tutorial/application-distribution)
