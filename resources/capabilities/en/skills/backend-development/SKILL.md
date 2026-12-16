---
name: backend-development
description: "Implement APIs, business logic, and reliable data flows. Use this for services, background jobs and business APIs."
---

# Backend development

Use this for services, background jobs and business APIs.

## Method

1. Identify callers, ownership and request and response contracts.
2. Validate inputs and permissions at the trusted boundary.
3. Implement consistent writes, concurrency handling, retry limits and failure responses.
4. Use actual requests to verify success, rejection and recovery.

## Practical details

- Define transactional boundaries and idempotency where retries could duplicate a write.
- Keep credentials out of logs. Return actionable errors with only necessary detail.

## Before finishing

- Check access and resource isolation.
- Verify persisted effects and relationships.
- Test duplicate submissions and dependency failure.

## Deliverable

Service implementation, interface and request evidence.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Relate courses and students to individual assignment submissions and reviews.

## References

- [RFC 9110 HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110.html)
- [OWASP API Security Top 10](https://owasp.org/projects/api-security-project)
