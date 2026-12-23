# Changelog

## Unreleased

- Reduced traffic between Electron processes by sending only changed rows when the session list stays in order. Repeated usage and metadata readings no longer refresh the interface.
- Limited session rendering to the visible area and nearby rows. The collapsed strip skips updates when its icons, counts and timer are unchanged.
- Handled pointer exits immediately on macOS and Windows and grouped simultaneous Codex log ownership queries.
- Reduced the delay when reopening after inactivity. The panel can reuse its hidden session list and idle animations. Approval cards stay unmounted while closed.
- Added mouse movement handling alongside the cursor timer on macOS and Windows. A single frame on approach prepares the renderer.
- Deferred provider maintenance until the panel stays open and reused recent usage data for automatic refreshes. Manual refresh still queries the providers.
- Consolidated the project into one Electron app. Build, test and packaging commands now run at the repository root.
- Preserved Knotch Desktop settings, history and hook locations. Previous editions remain in the Git history.
- Moved passive log reading and SQLite queries to a worker. Added file notifications for new Codex sessions and batched event and interface updates.
- Reduced repeated layout, animation, timer and history rendering work.
- Fixed session ordering, simultaneous approvals, late responses, history retention, and Antigravity status updates after an answer.
- Kept full approval inputs out of automatic banners and restricted Settings updates to the data it uses.
- Protected unrelated hook configurations, added a channel for long home paths and improved shutdown cleanup.
- Added regression tests, a synthetic workload benchmark and an isolated Electron smoke test.
