---
name: api-integration
description: "Integrate external APIs and callbacks using actual documentation. Use this when integrating a service or responding to an API change."
---

# API and service integration

Use this when integrating a service or responding to an API change.

## Method

1. Verify the current documented contract, host, authentication and error semantics.
2. Map requests, response validation, pagination and optional fields.
3. Set timeouts, safe retry rules, rate handling and cancellation.
4. Check authorized calls and failures in a suitable test environment.

## Practical details

- Keep cloud and self-hosted configuration distinct. Keep secrets out of output.
- Reconcile uncertain writes before retry. A sample cannot establish the full contract.

## Before finishing

- Check denied access and invalid data.
- Verify repeated calls and timeouts.
- Distinguish live verification from fixtures.

## Deliverable

Integration, configuration guidance and request results.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Support authentication and endpoints for both hosted and self-managed services.

## References

- [RFC 9110 HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110.html)
- [RFC 9700 OAuth security best current practice](https://www.rfc-editor.org/rfc/rfc9700.html)
- [OpenAPI Specification](https://spec.openapis.org/oas/latest.html)
