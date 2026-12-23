#!/bin/zsh
# Builds and runs the automated tests.
. "${0:A:h}/env.sh"; cd "${0:A:h}/../Packages/KnotchKit"
swift build --build-tests 2>&1 | sed $'s/\x1b\\[[0-9;]*m//g' | grep -E '(Tests|Sources)/.*error|macro expansion.*error|^error: [a-z]' | cut -c1-260 | sort -u | head -20
[ $pipestatus[1] -eq 0 ] || { echo "the tests do not compile"; exit 1 }
swift test --skip-build 2>&1 | sed $'s/\x1b\\[[0-9;]*m//g' | grep -E '✘|recorded an issue|Expectation|Test run|Fatal|crash' | head -40
exit $pipestatus[1]
