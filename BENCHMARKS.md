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

## Regression checks

Set `KNOTCH_BUDGETS=1` to check the synthetic workloads in CI. For 1,000 single-row patches the benchmark reports both elapsed and CPU time. It enforces the byte budget and CPU budget separately. This keeps the cost of waiting for 1,000 event-loop turns on a shared host out of the CPU measurement. Node versions with `process.threadCpuUsage` measure the calling thread. Older supported versions use process CPU time. The new-file measurement uses elapsed time so it includes file notification latency.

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

## Memory

Measured on Linux 6.18 x64 (4 cores of an Intel Xeon at 2.10 GHz, Xvfb, software rendering) with Electron 45.8.2. The reference is `f2b880c`. Each run starts a temporary profile with 300 synthetic Codex logs and three working Claude sessions with transcripts of 1,500 steps, opens and closes the panel three times and samples eight seconds later. Both builds ran at the same time. The table reports medians of three runs per build, in MiB of private dirty memory: what a process wrote to and shares with no other.

| Process | f2b880c | Updated |
| --- | ---: | ---: |
| Main, with the log reader | 55.7 | 39.1 |
| Renderer | 65.1 | 21.1 |
| Everything, helpers included | 156.0 | 100.0 |

The graphics process takes either 22 or 27 MiB in any build, which moves the last row by as much. An empty Electron window takes about 73 in total.

Most of the renderer's memory was garbage: a forced collection took its DOM heap from about 40 MB to 5 MB. Two V8 limits make it collect sooner, and five seconds after the panel closes the window empties its caches. The log reader collects once after a long reading, which takes about 15 ms in its own thread. Opening right after such a cleanup still gives the first frame at 12 ms, as on the reference (7 samples each); the content is ready at 10 ms instead of 6. Opening and closing now use about a third of the keyframes, chosen where the spring bends, and stay within 0.2 points of the exact curve; one frame per 120 Hz refresh strayed by up to 1 point. Main thread time for an opening and closing did not get worse: 97 and 103 ms, against 106 and 107 ms on the reference.

| CPU of all processes, panel closed, in % of a core | f2b880c | Updated |
| --- | ---: | ---: |
| Three working agents whose rings started at different moments (2 runs of 8 s) | 5.3 | 4.5 |
| At rest, with the cursor far away (1 run of 10 s) | 1.3 | 0.7 |

At rest nearly all of it is looking at the cursor, which only Linux has to do this often.

The savings on macOS and Windows were not measured. Run `npm run bench:memory` on Linux with a display. For another build, pass its folder: `node bench/memory.cjs ../reference`.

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

In this larger scenario `5aa9fee` mounted 16 rows on opening. A single one-minute hover sample gave 63 ms on `a329854` and 65 ms on `5aa9fee`. An intermediate build with 20 rows initially mounted took 44 ms. These samples show variation and do not establish a change in first-frame latency for 64 sessions. The five subsequent openings on `5aa9fee` ranged from 4 to 12 ms.

## Five and ten minutes of inactivity

These tests use the same 8 GiB M1 Mac and Electron 45.8.2. Each isolated profile opens twice, rests for the requested interval, opens once, then repeats five times with one-second pauses. Four simulated Codex sessions stay active without further updates. Live provider monitoring and usage queries are disabled. The app still reads the OS cursor position, but input coordinates are simulated. The test never moves the real cursor.

Timing starts when the pointer enters the strip. A short approach starts 165 points below the screen edge and waits 35 ms before entry. A longer approach starts at 380 points with two extra 25 ms steps. Actual approach times include OS scheduling delays. The first and next frame columns measure animation frame callbacks once the panel is mounted and accepts input. The warm column is the median of the five subsequent first frames. Screen presentation and the rest of the opening animation fall outside these timings.

There is one long pause per row. The reference and updated profiles ran close together, with overlapping idle intervals. CPU load, memory pressure and scheduling varied during these runs. The results describe these trials on this Mac.

| Approach | Rest (min) | Build | Approach (ms) | First (ms) | Next (ms) | Warm (ms) | CPU (%) | Footprint (MiB) | RSS (MiB) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Short | 5 | `5aa9fee` | 46 | 59 | 113 | 9 | 2.81 | 107.40 | 78.26 |
| Short | 5 | Updated | 38 | 12 | 30 | 9 | 0.21 | 106.15 | 68.80 |
| Short | 10 | `5aa9fee` | 47 | 46 | 104 | 11 | 3.85 | 108.00 | 76.26 |
| Short | 10 | Updated | 40 | 17 | 34 | 10 | 0.25 | 105.83 | 63.97 |
| Long | 5 | `5aa9fee` | 90 | 7 | 25 | 8 | 4.74 | 105.22 | 95.30 |
| Long | 5 | Updated | 88 | 9 | 25 | 7 | 0.30 | 105.07 | 84.01 |
| Long | 10 | Updated | 102 | 19 | 36 | 8 | 0.25 | 106.52 | 60.13 |

On the short approach the updated panel took 3 ms longer than its warm median after five minutes and 7 ms longer after ten. The second frame callback also arrived earlier in both trials. Idle CPU time fell by about 93% and median physical footprint fell by 1.25 and 2.17 MiB respectively. On the long approach the five-minute first frame took 2 ms longer than the reference and both second frames arrived in 25 ms. The ten-minute long approach has no paired reference.

An earlier experiment started layout immediately on approach. Its ten-minute short approach took 92 ms, with 82 ms gone by the time the renderer observed the expansion. This revision requests a frame first, skips the speculative work if the panel has already opened and lets an actual open interrupt preparation. No periodic render keeps the panel awake. After 30 seconds without session updates the compact progress rings stop spinning. Waiting alerts still pulse.

### Reproducing the long pauses

```sh
npm run bench:idle -- 300 --verify
npm run bench:idle -- 600 --verify
npm run bench:idle -- 300 --glide --verify
npm run bench:idle -- 600 --glide --verify
```

For the reference build, copy this revision's `bench/open.cjs` and `bench/idle.cjs` into a separate checkout of `5aa9fee`, run `npm ci` and `npm run build`, then use `node bench/idle.cjs 300 --verify` or the corresponding arguments above. Add `--samples` for individual readings. The additional command `node bench/open.cjs 11 --hover --large --check-motion --verify` checks that the compact rings stop after a silent period and restart on a new event.

The external macOS sampler reads cumulative process CPU times and memory counters for Electron and its helpers every ten seconds. It starts 60 seconds into the pause and stops ten seconds before approach. That gives 24 samples for five minutes and 54 for ten. CPU is the change in user plus system time divided by elapsed time, where 100% represents one core. Physical footprint is the sum of macOS memory charges including compressed memory. Resident size (RSS) can double-count shared pages and varies with paging. Both memory columns use medians. These measurements exclude startup and interaction peaks.
