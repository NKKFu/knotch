# Knotch testing

For a small edit, run the relevant focused checks. Avoid repeating full builds and unrelated suites while iterating. Before a requested commit, verify the affected platforms and report any failures or unavailable environments.

## Native checks

Use Node.js 22.13+ or 24 LTS and run `npm ci` in a clean checkout. On a Mac with Homebrew Node 22 outside PATH, run `export PATH="$(brew --prefix node@22)/bin:$PATH"` first.

- `npm run test:overlay` exercises the overlay controller with a simulated display and clock. Shared cases include hovering, resizing, Home, click-through and pinning. Windows and macOS also exercise forwarded mouse events. Linux uses polling. Only macOS exercises menu-bar avoidance and physical notch layouts.
- `npm run check` runs TypeScript, Vitest and the production build.
- After building, run `node bench/smoke.mjs` and `npm run test:panel` from a desktop session. The latter uses a real Electron renderer, synthetic sessions and simulated cursor positions. It checks reopening, pinning, scrolling and approval privacy without moving the user's pointer.
- On headless Linux, prefix each Electron command with `xvfb-run -a`. Keep Chromium sandboxing enabled. Install `lsof` for log and database ownership tests.
- On macOS, also run `node bench/desktop.cjs` after building for language and update controls.

## OSMates on Apple silicon

Run `osmates vm list` first. Reuse the stopped base machines. Run the native checks above on the Mac and `npm run test:osmates` for all three guests. To target specific guests use `npm run test:osmates -- debian ubuntu` or `npm run test:osmates -- windows`.

The runner archives the **current contents of Git-tracked files**, including uncommitted edits. New files must be in the index to be included. Check `git status --short` before claiming coverage. Each guest gets the same archive in a disposable clone, installs locked dependencies, then runs the build, tests, smoke and panel checks. A failed target makes the command fail even if a later target passes. No push or hosted CI is required.

### First setup on a new Mac

Install [OSMates](https://osmates.com/docs/install) with `brew install --cask osmates`, open it and start the background service. Create only the missing machines from the repository root, one at a time. Allow each to finish and stop before testing.

| Machine | Setup command |
| --- | --- |
| knotch-debian-13 | `bash scripts/osmates/setup.sh debian` |
| knotch-ubuntu-26.04 | `bash scripts/osmates/setup.sh ubuntu` |
| knotch-win11 | `bash scripts/osmates/setup.sh windows "/path/to/Windows11_ARM64.iso"` |

Use the [Microsoft Windows 11 ARM64 ISO](https://www.microsoft.com/software-download/windows11arm64) and verify its SHA-256 against Microsoft's value for the chosen language. Windows setup installs Pro unattended, requires authorization for the license terms and leaves activation to the license holder. OSMates stores the generated local password in the Mac Keychain. Never put passwords or keys in the checkout.

Linux guests run ARM64 Node and Electron under Xvfb. Windows 11 ARM64 runs x64 Node and Electron under emulation to match the shipping application architecture. Report the guest and process architectures separately. Source checks do not validate packaged installers or physical input devices.
