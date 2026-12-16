---
name: desktop-development
description: "Build desktop windows, local capabilities, and cross-platform behavior. Use this to build or maintain Electron and other desktop applications."
---

# Desktop development

Use this to build or maintain Electron and other desktop applications.

## Method

1. Map renderer, host and OS responsibilities and existing platform support.
2. Expose only necessary operations over validated, narrow bridges.
3. Handle window lifecycle, cancellation, resource paths and permissions.
4. Build the intended artifact and check startup, reopening and normal exit on available systems.

## Practical details

- Keep untrusted previews isolated from system operations.
- Check packaged resources independently of development paths and environment variables.

## Before finishing

- Validate IPC arguments and request origins.
- Verify cleanup of owned services and windows.
- Distinguish built packages from systems actually exercised.

## Deliverable

Desktop implementation, packaged output and platform checks.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Open a local AI tool's deliverable in an isolated desktop preview.

## References

- [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security)
- [Tauri inter-process communication](https://v2.tauri.app/concept/inter-process-communication/)
- [Windows app design guidance](https://learn.microsoft.com/en-us/windows/apps/design/)
