# Product checks and delivery

## Choose a meaningful test

Confirm the version, normal entry point, user goal and acceptance condition. Work in an isolated environment with reproducible inputs. Execute the primary task, one important boundary and recovery. Reopen saved work. Verify observable results and actual output files. Distinguish implementation evidence from a successful run.

## Findings and fixes

Report the shortest reproduction, impact, expectation, observation and evidence. Separate reproducible defects, questions and opportunities. Preserve the failing example and rerun it after an authorized correction. Check affected behavior independently.

## Package and file checks

With a compatible Node.js installation, generate a manifest on standard output and save it to a new file if needed.

```sh
node /path/to/file_manifest.mjs /delivery app.zip guide.pdf
node /path/to/file_manifest.mjs /delivery --verify /records/manifest.json
```

Verification exits with 0 for matching listed files and 1 for differences, missing files or an invalid manifest. It checks only listed files. Directory completeness, signatures, publication and functionality require separate checks.

## Local and public delivery

Distinguish development builds, installers, updates and published releases. Launch packaged software through its normal entry point and check resources, preload, native bridges and persisted data. Uploads, pushes, account actions and publication need authorization. When resuming, reconcile prior effects.

For browser checks observe the actual page. SelfMe runs autonomous checks in the background. Opening a link only hands it to a browser. Use the dedicated window for visible interaction or login. Suspend input and observation during handoff and inspect again after explicit return. Keep personal browser sessions separate and avoid replaying submissions.
