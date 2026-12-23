# Changelog

## Unreleased

- Consolidated the project into one Electron app. Build, test and packaging commands now run at the repository root.
- Preserved Knotch Desktop settings, history and hook locations. Previous editions remain in the Git history.
- Moved passive log reading and SQLite queries to a worker. Added file notifications for new Codex sessions and batched event and interface updates.
- Reduced repeated layout, animation, timer and history rendering work.
- Fixed session ordering, simultaneous approvals, late responses, history retention, and Antigravity status updates after an answer.
- Kept full approval inputs out of automatic banners and restricted Settings updates to the data it uses.
- Protected unrelated hook configurations, added a channel for long home paths and improved shutdown cleanup.
- Added regression tests, a synthetic workload benchmark and an isolated Electron smoke test.
