# Contributing to Knotch Desktop

Start with a small example of what should happen and what happens instead. Use [issues](https://github.com/NKKFu/knotch/issues/new/choose) for bugs and feature requests. Report security issues [privately](SECURITY.md).

## Development

Use Node.js 22.13+ or 24 LTS. Run `npm ci` at the repository root, then `npm run dev`. The development app can read your real tool sessions. Use the isolated tests for synthetic data.

- The main process in `src/main` owns session monitoring, hooks, permissions, settings and updates.
- The preload bridge exposes a narrow API. Keep approval details out of Settings and limit privileged actions to the intended window.
- Add interface strings to `src/shared/locale.ts` and check English and Brazilian Portuguese. Preserve names, paths, commands and tool output.
- Add a regression test under `test/` for a bug fix. Run `npm run check` and, with a desktop available, `npm run smoke`. The smoke test uses a temporary profile.
- See [AGENTS.md](AGENTS.md) for native overlay and Electron tests, plus reproducible OSMates checks on Linux and Windows.
- On macOS, run `npm run test:desktop` to exercise language switching and update controls. After a build, `node bench/desktop.cjs docs/images` captures synthetic sessions and update screens. Commit just the images used in the README.
- For performance changes, follow [BENCHMARKS.md](BENCHMARKS.md). Record OS, CPU, build, workload, sample count and before/after results. Run `KNOTCH_BUDGETS=1 npm run bench` on a POSIX shell to apply the same limits as CI.

Open a focused pull request against `main`. Describe your test coverage, platform limitations and any new network requests. Keep private logs, local agent configuration, signing credentials and build output out of Git.

## Releasing

1. Run `npm version X.Y.Z --no-git-tag-version`. Update the changelog, README links, dependency notices and `docs/releases/X.Y.Z.md`. Review the signing status described in those notes.
2. Merge to `main` and open **Actions → Desktop release → Run workflow**. Enter the package version on `main` without a leading v. Leave **Publish** off for a rehearsal. You can rehearse a version that already has a tag. Rehearsals test Sparkle with disposable keys.
3. The workflow runs desktop checks, builds the two Mac architectures, Windows x64 and Linux x64, and exercises each packaged executable. Review the platform artifacts and the checksums and updater channels in `knotch-rehearsal-metadata`. A rehearsal creates no public tag.
4. Run again with **Publish** enabled to release the tested commit. Publication requires all jobs to pass and the revision to still be at the head of `main`. Check the public downloads, SHA256SUMS.txt and the update screen on an older installation.

For local packaging, use the [platform commands](README.md#build-and-verify). Set `KNOTCH_DIST` to a separate output directory when your active app lives under `release/`. The packager never publishes by itself. To generate updater feeds locally, copy just the installers, archives and Windows .exe.blockmap into a clean folder. Sign both Mac feeds as described below, then run `node scripts/manifest.cjs <folder>` once. The manifest command verifies the two feed signatures, release URLs and DMGs using the embedded public key before writing SHA256SUMS.txt.

### Sparkle updates

The minimum macOS version is 13. The Mac build pins the Sparkle binary in `scripts/sparkle-sdk.cjs`. Refresh the digest and third-party notices together when upgrading. The app retains its Electron main process and UI. Koffi loads the native bridge for new Mac releases.

On a Mac, run `node bench/sparkle.cjs "/path/to/Knotch Desktop.app"` to test installation and relaunch. Add `--on-quit` to test a normal quit. Both use disposable bundle copies, temporary keys and a loopback web server. The tests corrupt the feed and the disk image separately before performing a valid update.

Use GitHub Releases with stable tags matching the package version. Place both Mac DMGs in the staging folder with the Windows and Linux artifacts. On the release Mac, the official Sparkle signing utility reads the key from the login Keychain under account `app.knotch.desktop.sparkle`.

```sh
node scripts/sparkle-feed.cjs dist arm64
node scripts/sparkle-feed.cjs dist x64
node scripts/manifest.cjs dist
```

Upload both signed XML files and the remaining files in `dist/` to the same draft before publication. Leave the DMGs and XML unchanged after signing. A fork needs its own repository URLs, bundle identifier and Sparkle key. Keep the private key backed up securely. Losing it requires a manual migration to a new trust anchor.

For automated **Publish** runs, the maintainer must provision the matching base64 Sparkle key as the protected `KNOTCH_SPARKLE_KEY` secret. The signing step passes it to Sparkle on standard input. If you keep the key on your Mac, run the workflow as a rehearsal and sign and publish locally.

### Platform signing

Set secrets in GitHub Actions. Keep certificate data and passwords out of the repository. For macOS supply `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. The workflow maps the first two to `CSC_LINK` and `CSC_KEY_PASSWORD` for electron-builder. Developer ID builds use hardened runtime and notarization.

For Windows supply `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`. Without signing credentials the workflow produces ad hoc Mac builds and unsigned Windows packages. Verify the platform signatures before describing any build as signed or notarized.
