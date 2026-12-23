# Desktop performance measurements

Measured locally on Apple M1, macOS 27.2.1 arm64, Node.js 22.23.1 and Vitest 5.1.2. The baseline is the Electron app under `desktop/` at commit `f051169`. Both builds used the same test fixtures and dependencies. Results below are the median of three benchmark runs for each version.

| Operation | Baseline | Electron at repository root |
| --- | ---: | ---: |
| Process 10,000 events and serialize 100 UI updates | 74.85 ms | 8.71 ms |
| JSON encoding of those updates | 7,020,300 bytes | 1,069,300 bytes |
| Compute the strip width 10,000 times | 10.31 ms | 0.45 ms |
| Detect the first session file created just after startup | 15,016.28 ms | 44.97 ms |

The event test simulates 64 sessions with 500 history entries. It replays 100 bursts of 100 tool events and waits one event-loop turn after each burst. Each run uses a warm-up round and five timed rounds. The byte count estimates the size of the updates with JSON encoding. Electron's actual IPC encoding differs. File parsing, rendering and startup are outside the replay timing.

The discovery test writes a new log immediately after the watcher starts in an empty folder. This catches the longest part of the previous 15-second polling cycle. The new watcher coalesces file notifications for 30 ms. Platform support and file system behavior can affect latency. The application also samples recent logs for missed appends and rescans for changes.

## Reproduce

Run `npm ci` followed by `npm run bench` on this revision. To compare the original Electron implementation, run the following from this repository with a POSIX shell and Git history available. The separate copy keeps the baseline dependencies and generated files outside the current checkout.

```sh
baseline="$(mktemp -d)"
git archive f051169:desktop | tar -x -C "$baseline"
cp -R bench "$baseline/"
(
  cd "$baseline" || exit 1
  npm ci
  ./node_modules/.bin/vitest run --config bench/vitest.config.mts --reporter=verbose --silent=false
)
```

The benchmark falls back to individual event delivery on the baseline. Compare the measurements on the same machine. They describe the operations in this test. Real-world responsiveness also depends on renderer workload, local data, active tools and operating system scheduling.
