#!/usr/bin/env bash
# Create a fresh test machine. Windows requires a licensed ARM64 ISO.
set -euo pipefail
case "${1:-}" in
  debian) image=debian-13 ;;
  ubuntu) image=ubuntu-26.04 ;;
  windows)
    [[ -f "${2:-}" ]] || { echo 'Pass the path to the Microsoft Windows 11 ARM64 ISO.' >&2; exit 2; }
    # OSMates stores the local account password in the Mac keychain.
    node -e "console.log(require('node:crypto').randomBytes(19).toString('hex')+'Az9!')" |
      osmates vm create knotch-win11 --image windows --iso "$2" --edition pro --user knotchtest \
        --cpus 6 --memory 10G --clipboard off --password-stdin --start --no-window
    osmates vm set knotch-win11 --no-drag-and-drop --no-app-launchers
    bash "$(dirname "$0")/windows-runtime.sh"
    bash "$(dirname "$0")/windows-node.sh"
    exit 0 ;;
  *) echo 'Usage: bash scripts/osmates/setup.sh debian|ubuntu|windows [ISO]' >&2; exit 2 ;;
esac

vm=knotch-$image
osmates vm create "$vm" --image "$image" --cpus 4 --memory 6G --clipboard off --start --no-window
osmates vm exec "$vm" --stdin -- bash -es <<'GUEST'
export DEBIAN_FRONTEND=noninteractive
# Debian cloud images can lack console-setup on the first boot.
cloud-init status --wait || cloud-init status --long || true
apt-get -o Acquire::Retries=3 update
apt-get install -y --no-install-recommends curl ca-certificates xz-utils xvfb xauth libgtk-3-0t64 \
  libnss3 libasound2t64 libgbm1 libxss1 libxtst6 fonts-liberation console-setup lsof git dbus-x11 dbus-daemon
cd /tmp
file=node-v22.24.0-linux-arm64.tar.xz
curl -fsSLO --retry 3 "https://nodejs.org/dist/v22.24.0/$file"
echo "2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152  $file" | sha256sum -c -
tar xJf "$file" --strip-components=1 -C /usr/local
useradd -m -s /bin/bash knotchtest
node -v
GUEST
osmates vm stop "$vm"
