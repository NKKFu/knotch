# Desktop performance measurements

Measured locally on Apple M1, macOS 27.2.1 arm64, Node.js 22.23.1 and Vitest 5.1.2. The baseline is the Electron app under `desktop/` at commit `f051169`. Both builds used the same test fixtures and dependencies. Results below are the median of three benchmark runs for each version.

| Operation | Baseline | Electron at repository root (2629342) |
| --- | ---: | ---: |
| Process 10,000 events and serialize 100 UI updates | 74.85 ms | 8.71 ms |
| JSON encoding of those updates | 7,020,300 bytes | 1,069,300 bytes |
| Compute the strip width 10,000 times | 10.31 ms | 0.45 ms |
| Detect the first session file created just after startup | 15,016.28 ms | 44.97 ms |

The event test simulates 64 sessions with 500 history entries. It replays 100 bursts of 100 tool events and waits one event-loop turn after each burst. Each run uses a warm-up round and five timed rounds. The byte count estimates the size of the updates with JSON encoding. Electron's actual IPC encoding differs. File parsing, rendering and startup are outside the replay timing.

The discovery test writes a new log immediately after the watcher starts in an empty folder. This catches the longest part of the previous 15-second polling cycle. The new watcher coalesces file notifications for 30 ms. Platform support and file system behavior can affect latency. The application also samples recent logs for missed appends and rescans for changes.

## Incremental session updates

The next comparison uses `a329854` and the same benchmark file on both builds. Each run has one warm-up and five timed rounds. Numbers are medians of three runs per build on the same Mac.

| Workload | a329854 | Incremental updates |
| --- | ---: | ---: |
| 1,000 individual tool events across 64 sessions, including JSON encoding | 55.06 ms | 17.60 ms |
| JSON size of the 1,000 updates | 10,629,000 bytes | 190,520 bytes |
| 10,000 events in 100 bursts with 500 history entries | 10.60 ms | 7.57 ms |
| JSON size of the 100 updates | 1,069,300 bytes | 1,069,300 bytes |

In the first test each event gets its own event-loop turn. The session order stays fixed and each message replaces one row. This cut the JSON size by 98.2% and processing time by 68%. The burst test changes all 64 sessions between deliveries, so each message still carries the full list. The renderer also receives a full list when membership or ordering changes. These timings exclude Electron transport and rendering.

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

The benchmark falls back to individual event delivery on the baseline. To compare incremental updates, replace `f051169:desktop` with `a329854` in the archive command. Compare measurements on the same machine. Real-world responsiveness also depends on renderer workload, local data, active tools and operating system scheduling.

## Reopening after inactivity

Measured on the same Mac with Electron 45.8.2. The reference is the Electron-only build at `2629342`. The comparison uses a separate Electron profile with four synthetic Codex sessions, local agent monitoring off and no provider queries. Each run opens the panel twice, waits one minute while it is closed, then opens it again. The table reports medians across three runs per build.

| Time from the local expand command | 2629342 | a329854 |
| --- | ---: | ---: |
| First frame callback with the panel mounted after 60 seconds | 147 ms | 62 ms |
| Following frame callback after 60 seconds | 177 ms | 116 ms |
| First frame callback after 1 second, 18 samples per build | 28 ms | 12 ms |

The three one-minute first-frame samples were 161, 147 and 27 ms on the baseline and 26, 62 and 72 ms after the changes. These short local runs vary with scheduling and memory pressure. The first-frame metric measures the animation frame callback with visible panel structure. Physical screen presentation, animation completion, process launch and AI service latency are outside the measured interval.

Run `npm run bench:open -- 60` on macOS or Linux with a display. For a baseline comparison, copy `bench/open.cjs` into a checkout of `2629342`, install dependencies, run `npm run build` there and run `node bench/open.cjs 60`. The runner installs its observer before the pause so the measurement does not wake the renderer in advance.

Use `--hover` to simulate motion at the Electron window boundary. The test approaches from below, waits 35 ms and then enters the strip. Timing starts at entry. One run per version after a 60-second pause gave 56 ms and 38 ms for the first frame callback, respectively. This test exercises application event handling without moving the system cursor. It cannot measure how the OS delivers physical input.

In an additional simulated hover run after three minutes of inactivity the optimized build reached the first frame callback in 71 ms. The next five openings ranged from 7 to 17 ms. This single sample is a longer-pause check, without a paired three-minute baseline.

Use `npm run bench:open -- 60 --hover --large --verify` to exercise 64 sessions. This also checks that an update received while closed appears on the next opening, at most 20 rows are mounted initially, the first and last rows are reachable, and approval details disappear on close.

In this larger scenario the final build mounted 16 rows on opening. A single one-minute hover sample gave 63 ms on `a329854` and 65 ms on the final build. An intermediate build with 20 rows initially mounted took 44 ms. These samples show variation and do not establish a change in first-frame latency for 64 sessions. The five subsequent openings on the final build ranged from 4 to 12 ms.
