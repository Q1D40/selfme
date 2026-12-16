---
name: data-migration
description: "Design data structures and migrate existing records compatibly. Use this when fields, storage or versions change."
---

# Data and migration

Use this when fields, storage or versions change.

## Method

1. Inspect current schemas, data relationships and existing migrations.
2. Plan compatible reads and writes, version boundaries and recovery.
3. Test on copies of old, empty and partially damaged datasets.
4. Apply the migration only within scope and independently compare records.

## Practical details

- Keep a restorable original and avoid destructive defaults.
- Make interrupted upgrades safe to resume or roll back.

## Before finishing

- Verify keys, counts and ownership.
- Reopen data after migration.
- Check repeat execution and recovery.

## Deliverable

Migration, compatibility guidance and data checks.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Preserve folders, ownership and history while changing how projects relate to chats.

## References

- [SQLite schema changes](https://www.sqlite.org/lang_altertable.html)
- [PostgreSQL schema changes](https://www.postgresql.org/docs/current/ddl-alter.html)
