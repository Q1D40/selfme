# Delivering a change in an existing project

## Identify the working structure

Start with project instructions, manifests, lockfiles, build scripts, entry points and an existing test. Locate callers and owners of state. Check the working tree before making edits. Preserve unrelated work. A directory name alone cannot establish a boundary.

Where available, run `node /path/to/workspace_inventory.mjs /project` to inspect workspace declarations. Confirm the root, package manager, version and dependencies before choosing commands. Review [npm workspaces](https://docs.npmjs.com/cli/v11/using-npm/workspaces/) for npm projects. Follow the actual manager in other projects.

## Choose checks by impact

- For UI changes, verify inputs and rendered state, cancellation, error recovery, long content and accessibility.
- For APIs and jobs, check validation, access, concurrency, retries, cancellation, persisted effects and partial failure.
- For storage, preserve a baseline, run migrations on disposable old and empty data and verify relationships and recovery after interruption.
- For desktop and mobile, test real lifecycle events, packaged resources, isolation and system permissions. Label simulator and device coverage.
- For a refactor, capture existing behavior first. Run a focused regression before broadening the scope.

## Finish

Implement one complete path and verify it through its real entry point. Add tests where they guard a practical risk. Recheck shared libraries, package consumers and declared targets. Remove obsolete assets only after checking use and ownership. Give launch and verification commands, observed results, known gaps and rollback steps. Obtain permission before changing remote systems.
