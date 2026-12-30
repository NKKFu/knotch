#!/usr/bin/env bash
# Run the tracked working tree in disposable guests. Keep the base images stopped.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if [[ $# == 0 ]]; then set -- debian ubuntu windows; fi
for target in "$@"; do
  case "$target" in
    debian|ubuntu|windows) ;;
    *) echo 'Usage: npm run test:osmates -- [debian] [ubuntu] [windows]' >&2; exit 2 ;;
  esac
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
archive="$work/knotch.tar"
# Exclude deleted files, untracked secrets, .git, build output and host dependencies.
git ls-files -z | while IFS= read -r -d '' file; do
  if [[ -f "$file" || -L "$file" ]]; then printf '%s\0' "$file"; fi
done | COPYFILE_DISABLE=1 tar --no-xattrs -cf "$archive" --null -T -
echo "Tracked working tree based on $(git rev-parse --short HEAD)"
shasum -a 256 "$archive"

linux_guest() {
  osmates run "$1" --timeout 900 --copy-in "$archive:/tmp/source.tar" -- bash -ec '
    chmod 644 /tmp/source.tar
    if [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null) == 1 ]]; then
      echo "profile knotch-ci /home/knotchtest/project/node_modules/electron/dist/electron flags=(unconfined) { userns, }" | apparmor_parser -r
    fi
    runuser -u knotchtest -- bash -ec "
      cd /home/knotchtest
      mkdir project
      cd project
      tar xf /tmp/source.tar
      uname -m
      command -v lsof
      head -1 /etc/os-release
      node -v
      npm ci --no-audit --no-fund --prefer-offline
      npm run check
      dbus-run-session -- xvfb-run -a node bench/smoke.mjs
      dbus-run-session -- xvfb-run -a npm run test:panel
    "
  '
}

windows_guest() {
  osmates run knotch-win11 --timeout 1800 --desktop --copy-in "$archive:C:\Users\Public\knotch.tar" \
    -- powershell.exe -NoProfile -NonInteractive -Command '
      $ErrorActionPreference = "Stop"
      $env:Path = "C:\Program Files\node-v22.24.0-win-x64;" + $env:Path
      Set-Location (New-Item -ItemType Directory -Path "$env:USERPROFILE\project").FullName
      tar.exe -xf C:\Users\Public\knotch.tar
      if ($LASTEXITCODE) { exit $LASTEXITCODE }
      [Environment]::OSVersion.VersionString
      node.exe -p "process.arch"
      npm.cmd ci --no-audit --no-fund --prefer-offline
      if ($LASTEXITCODE) { exit $LASTEXITCODE }
      # Install Electron once before parallel Vitest workers import it.
      node.exe node_modules/electron/install.js
      if ($LASTEXITCODE) { exit $LASTEXITCODE }
      npm.cmd run check
      if ($LASTEXITCODE) { exit $LASTEXITCODE }
      node.exe bench/smoke.mjs
      if ($LASTEXITCODE) { exit $LASTEXITCODE }
      npm.cmd run test:panel
      exit $LASTEXITCODE
    '
}

status=0
for target in "$@"; do
  echo "Running $target"
  case "$target" in
    debian) linux_guest knotch-debian-13 || status=1 ;;
    ubuntu) linux_guest knotch-ubuntu-26.04 || status=1 ;;
    windows) windows_guest || status=1 ;;
  esac
done
exit "$status"
