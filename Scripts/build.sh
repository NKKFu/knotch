#!/bin/zsh
# Builds the app: build.sh [Release|Debug]. Signs with the local identity, if any, or ad hoc.
set -e -o pipefail
. "${0:A:h}/env.sh"; cd "${0:A:h}/.."
config=${1:-Release}
identity=${SIGN_IDENTITY:-$(security find-identity -v -p codesigning | awk '/"/{print $2; exit}')}
xcodebuild -project Knotch.xcodeproj -scheme Knotch -configuration $config -derivedDataPath build/DerivedData \
  ${KNOTCH_DIST:+CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO} -destination 'platform=macOS,arch=arm64' CODE_SIGN_IDENTITY="${identity:--}" build > build/xcodebuild.log 2>&1 || { grep -E '(error|warning):|FAILED' build/xcodebuild.log | sort -u | head -40; exit 1 }
grep -E 'warning:' build/xcodebuild.log | sort -u | head -20 || true
rm -rf build/$config; mkdir -p build/$config
ditto build/DerivedData/Build/Products/$config/Knotch.app build/$config/Knotch.app
codesign --verify --deep --strict build/$config/Knotch.app && echo "ok: build/$config/Knotch.app"
