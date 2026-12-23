#!/bin/zsh
# Builds the package and shows only the diagnostics.
. "${0:A:h}/env.sh"; cd "${0:A:h}/../Packages/KnotchKit"
swift build -Xswiftc -diagnostic-style=llvm "$@" 2>&1 | sed $'s/\x1b\\[[0-9;]*m//g' | grep -E '(error|warning): |Compiling|Build complete' | sed -E 's|.*/Sources/||; s| \[#.*||' | sort -u | tail -${LINES_MAX:-45}
