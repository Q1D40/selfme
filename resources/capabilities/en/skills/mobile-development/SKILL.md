---
name: mobile-development
description: "Design and implement native or cross-platform mobile apps. Use this for native or cross-platform mobile applications."
---

# Mobile development

Use this for native or cross-platform mobile applications.

## Method

1. Identify framework, target systems, supported versions and device constraints.
2. Follow existing navigation and manage safe areas, keyboard and back actions.
3. Handle suspension, resume, permissions, offline state and recovery.
4. Build and test on available devices or simulators, noting gaps.

## Practical details

- Preserve input through interruptions and retries.
- Use platform conventions for gestures and permissions.

## Before finishing

- Check navigation and input on representative screens.
- Test denial and reconnection.
- Identify device-only behavior that remains untested.

## Deliverable

Mobile changes, build instructions and device observations.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Check text entry, back navigation and offline recovery.

## References

- [Android application fundamentals](https://developer.android.com/guide/components/fundamentals)
- [Running on a simulator or device in Xcode](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)
- [uni-app development guide](https://uniapp.dcloud.net.cn/tutorial/)
