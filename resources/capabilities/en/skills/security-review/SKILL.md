---
name: security-review
description: "Review data access, external input, and dependency risks. Use this to review permissions, dependency changes or service boundaries before release."
---

# Security and dependency review

Use this to review permissions, dependency changes or service boundaries before release.

## Method

1. Identify assets, authorized scope, trust boundaries and external inputs.
2. Review identity, least privilege, validation, credential handling and logging.
3. Check relevant dependency versions, provenance, update requirements and exposure.
4. Prioritize supported risks and verify authorized mitigations with safe isolated tests.

## Practical details

- Use synthetic records and redact sensitive evidence.
- Keep verification within scope. State what could not be inspected.

## Before finishing

- Confirm untrusted content stays isolated.
- Check that denied access has no side effects.
- Distinguish potential risks from verified behavior.

## Deliverable

Defensive findings, remediation and coverage limits.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Experience and delivery verification guide](../../plugins/quality-delivery/references/verification.md)
- [Verification path examples](../../plugins/quality-delivery/assets/checks.csv)
- [Delivery file checksum script](../../../plugins/quality-delivery/scripts/file_manifest.mjs)

## Example

Verify that a local preview is isolated from a desktop app's system bridge.

## References

- [OWASP Top 10 web application risks](https://owasp.org/projects/top-ten)
- [OWASP Application Security Verification Standard](https://asvs.owasp.org/)
