#!/bin/zsh
# Creates dist/Knotch.app and dist/Knotch-<version>.dmg from the Release build, without the debugging entitlement.
set -e -o pipefail
. "${0:A:h}/env.sh"; cd "${0:A:h}/.."
KNOTCH_DIST=1 Scripts/build.sh Release
version=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' build/Release/Knotch.app/Contents/Info.plist)
stage=$(mktemp -d); trap 'rm -rf "$stage"' EXIT
mkdir -p dist; rm -rf dist/Knotch.app dist/Knotch-$version.dmg
ditto build/Release/Knotch.app dist/Knotch.app
ditto dist/Knotch.app "$stage/Knotch.app"; ln -s /Applications "$stage/Applications"; cp Docs/READ-ME.txt "$stage/READ-ME.txt"
hdiutil create -quiet -volname "Knotch $version" -srcfolder "$stage" -fs APFS -format ULFO dist/Knotch-$version.dmg
identity=$(security find-identity -v -p codesigning | awk '/"/{print $2; exit}')
[ -n "$identity" ] && codesign -s "$identity" dist/Knotch-$version.dmg
hdiutil verify -quiet dist/Knotch-$version.dmg && codesign --verify --deep --strict dist/Knotch.app && ls -lh dist
